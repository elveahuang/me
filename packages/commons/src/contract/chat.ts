import type { ChatFilePart, ChatPart, ChatSendInput } from './types';

// ============================================================
// 对话消息分片解析与发送/导出辅助（Web / Mobile 共用，零框架依赖）
// ============================================================

export type ChatSegment =
    | { kind: 'text'; value: string }
    | { kind: 'reasoning'; value: string }
    | { kind: 'tool'; value: string; name: string; failed: boolean }
    | { kind: 'file'; value: string; url: string; mediaType: string; isImage: boolean; attachmentId?: string };

export type ChatFileSegment = Extract<ChatSegment, { kind: 'file' }>;

/**
 * 这次 Enter 是不是输入法在确认候选词。
 *
 * 中文 / 日文等输入法的合成期间按 Enter 只是「上屏」，不是提交：把它当成发送，
 * 发出去的就是半截拼音或未选定的一段文字。主流浏览器在这段 keydown 上 `isComposing` 为 true；
 * Safari 上 compositionend 先于 keydown 触发、`isComposing` 已经是 false，只能靠 keyCode 229
 * （"Process"）识别，所以两个条件要一起看。`keyCode` 虽已废弃，但这里正是它唯一可靠的用途。
 */
export function isImeEnter(event: { isComposing?: boolean; keyCode?: number }): boolean {
    return Boolean(event.isComposing) || event.keyCode === 229;
}

export interface ParseChatSegmentsOptions {
    /** 附件缺少 filename 时的默认展示名（由调用方按当前语言传入） */
    attachedFileLabel: string;
    /** tool part 缺少名称时的默认展示名 */
    toolCallLabel?: string;
    /** tool part 失败时的展示格式化 */
    toolFailedLabel?: (name: string) => string;
    /** 是否在 segments 中保留 tool 分片（默认 false，通常通过 extractToolNames 单独展示） */
    includeTools?: boolean;
}

interface RawPartShape {
    type?: unknown;
    text?: unknown;
    url?: unknown;
    mediaType?: unknown;
    filename?: unknown;
    toolName?: unknown;
    toolCallId?: unknown;
    state?: unknown;
    metadata?: { filename?: unknown; attachmentId?: unknown };
}

function asRawPart(raw: unknown): RawPartShape | null {
    return raw && typeof raw === 'object' ? (raw as RawPartShape) : null;
}

function asString(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

const INTERNAL_ATTACHMENT_URL_RE = /^\/api\/attachments\/([0-9a-f-]{36})\/raw$/i;

function attachmentIdFromUrl(url: string): string | undefined {
    return INTERNAL_ATTACHMENT_URL_RE.exec(url)?.[1];
}

function isChatToolPartType(type: string): boolean {
    return type === 'dynamic-tool' || type.startsWith('tool-');
}

/** 提取 AI SDK 工具 part 的模型工具名（dynamic-tool 取 toolName，静态 tool-<name> 取后缀） */
export function chatToolNameOf(part: unknown): string {
    const raw = asRawPart(part);
    if (!raw) return '';
    const type = asString(raw.type);
    if (type === 'dynamic-tool') return asString(raw.toolName);
    if (type.startsWith('tool-')) return type.slice('tool-'.length);
    return '';
}

function isToolPartFailed(part: RawPartShape): boolean {
    return part.state === 'output-error' || part.state === 'output-denied';
}

/**
 * 把 AI SDK UIMessage / 持久化 ChatMessage 的 parts 规整为前端渲染分片。
 * Web `ChatMessage.vue` 与 Mobile `ChatView.vue` 共用，避免两端各自维护协议字段提取逻辑。
 */
export function parseChatSegments(parts: ReadonlyArray<unknown> | null | undefined, options: ParseChatSegmentsOptions): ChatSegment[] {
    const out: ChatSegment[] = [];
    for (const rawPart of parts ?? []) {
        const part = asRawPart(rawPart);
        if (!part) continue;
        const type = asString(part.type);
        if (type === 'text') {
            const text = asString(part.text);
            if (text.trim()) out.push({ kind: 'text', value: text });
        } else if (type === 'reasoning') {
            const text = asString(part.text);
            if (text.trim()) out.push({ kind: 'reasoning', value: text });
        } else if (type === 'file' || type === 'reasoning-file') {
            const url = asString(part.url);
            if (!url) continue;
            const mediaType = asString(part.mediaType) || 'application/octet-stream';
            const filename = asString(part.filename) || asString(part.metadata?.filename) || options.attachedFileLabel;
            const attachmentId = asString(part.metadata?.attachmentId) || attachmentIdFromUrl(url);
            out.push({
                kind: 'file',
                value: filename,
                url,
                mediaType,
                isImage: mediaType.startsWith('image/'),
                ...(attachmentId ? { attachmentId } : {}),
            });
        } else if (isChatToolPartType(type) && options.includeTools) {
            const name = chatToolNameOf(part) || options.toolCallLabel || 'tool';
            const failed = isToolPartFailed(part);
            const value = failed && options.toolFailedLabel ? options.toolFailedLabel(name) : name;
            out.push({ kind: 'tool', value, name, failed });
        }
    }
    return out;
}

/** 提取单条消息中的去重工具名列表（气泡顶部徽标使用） */
export function extractToolNames(
    parts: ReadonlyArray<unknown> | null | undefined,
    options: { fallbackLabel?: string; formatFailed?: (name: string) => string } = {},
): string[] {
    const seen = new Set<string>();
    for (const rawPart of parts ?? []) {
        const part = asRawPart(rawPart);
        if (!part) continue;
        const type = asString(part.type);
        if (!isChatToolPartType(type)) continue;
        const name = chatToolNameOf(part) || options.fallbackLabel || '';
        if (!name) continue;
        const failed = isToolPartFailed(part);
        seen.add(failed && options.formatFailed ? options.formatFailed(name) : name);
    }
    return [...seen];
}

/** 提取单条消息中的纯文本内容（供两端单条复制按钮使用） */
export function extractPlainText(parts: ReadonlyArray<unknown> | null | undefined): string {
    const texts: string[] = [];
    for (const rawPart of parts ?? []) {
        const part = asRawPart(rawPart);
        if (part?.type === 'text') {
            const text = asString(part.text);
            if (text) texts.push(text);
        }
    }
    return texts.join('\n');
}

/** 构造 AI SDK useChat.sendMessage 的发送载荷（文本 part + 附件 file parts，保留顺序与附件 metadata） */
export function buildChatSendInput(text: string, files: ChatFilePart[]): ChatSendInput {
    const parts: ChatPart[] = [];
    if (text) parts.push({ type: 'text', text });
    parts.push(...files);
    return { parts };
}

/** 归一化导出用的消息分片数组 */
export function toExportMessageParts(parts: ReadonlyArray<unknown> | null | undefined): Array<Record<string, unknown> & { type: string }> {
    return (parts ?? []).map((part) => {
        const raw = part && typeof part === 'object' ? (part as Record<string, unknown>) : {};
        return { ...raw, type: typeof raw.type === 'string' ? raw.type : '' };
    });
}
