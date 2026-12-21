import {
    convertToModelMessages,
    createUIMessageStreamResponse,
    isStepCount,
    streamText,
    toUIMessageStream,
    type TextStreamPart,
    type Tool,
    type ToolSet,
    type UIMessage,
} from 'ai';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import {
    agentKnowledgeBases,
    agentMcpServers,
    agents,
    agentSkills,
    agentTools,
    attachments as attachmentsTable,
    conversations,
    messages as messagesTable,
    skills,
    tools as toolsTable,
} from '../db/schema';
import type { ApiContext } from '../utils/api-context';
import { consumeChatQuota } from '../utils/billing';
import { db } from '../utils/db';
import { extractDocumentText } from '../utils/document-parser';
import { retrieveContext } from '../utils/embedding';
import { createApiError } from '../utils/errors';
import { requireUser } from '../utils/guard';
import { errorLogFields, logger } from '../utils/logger';
import { closeMcpConnections, connectEnabledMcpServers, mergeMcpTools } from '../utils/mcp';
import { resolveModel } from '../utils/providers';
import { isUuid } from '../utils/query';
import { rateLimit } from '../utils/rate-limit';
import { readCappedJsonBody } from '../utils/request-body';
import { buildSelfConfigTool } from '../utils/self-config';
import { getObjectBounded, pickStorageConfig, resolveStorageConfigMap } from '../utils/storage';
import { buildSystemPrompt } from '../utils/system-prompt';
import { buildToolSet } from '../utils/tools';

const MAX_CONTEXT_MESSAGES = 24;
/** 送入模型的上下文字符预算（约 96K 字符，含历史工具结果与文本），超出的早期消息整条丢弃 */
const MAX_CONTEXT_CHARS = 96_000;
/** 单条用户消息文本上限（字符）：超过直接 413，不让一条请求撑爆上下文后挤掉所有历史 */
const MAX_USER_TEXT_CHARS = 16_000;
/** 同一用户同时在途的对话流上限：每条流都会持续占用上游模型连接并落库，并发数按用户收口 */
const MAX_CONCURRENT_CHAT_STREAMS = 3;
const TOOL_TIMEOUT_MS = 30_000;
const FIRST_CHUNK_TIMEOUT_MS = 60_000;
const CHUNK_TIMEOUT_MS = 60_000;
const INTERNAL_ATTACHMENT_PATH = /^\/api\/attachments\/[0-9a-f-]{36}\/raw$/i;
const MAX_ATTACHMENT_REFS = 500;
/** 单次请求只接受最近至多 20 条用户消息；历史一律以服务端库为准 */
const MAX_MESSAGES_PER_REQUEST = 20;
const CLIENT_MESSAGE_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;
const MAX_MESSAGE_BYTES = 512 * 1024;
const MAX_CHAT_BODY_BYTES = 2 * MAX_MESSAGE_BYTES;
/** 仅最新用户消息内联图片/文档正文；历史消息附件一律转文本占位摘要，避免重复拉取与 token 暴涨 */
const MAX_MODEL_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_MODEL_DOC_BYTES = 2 * 1024 * 1024;
const MAX_MODEL_DOC_CHARS = 12_000;
const MAX_ATTACHMENT_TOTAL_BYTES = 8 * 1024 * 1024;
const DOCUMENT_EXT_RE = /\.(txt|md|markdown|csv|tsv|json|html|htm|docx|pdf)$/i;
const GENERIC_CHAT_ERROR = '生成回复时出错，请稍后重试';
const TIMEOUT_CHAT_ERROR = '模型响应超时，请稍后重试';
const TOOL_TIMEOUT_ERROR = '工具执行超时，请稍后重试';

function isExtractableDocument(filename: string, mimeType: string): boolean {
    if (DOCUMENT_EXT_RE.test(filename)) return true;
    const lower = mimeType.toLowerCase();
    return (
        lower.startsWith('text/') ||
        lower === 'application/pdf' ||
        lower === 'application/json' ||
        lower === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    );
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function internalAttachmentId(value: string): string | null {
    const match = value.match(/^\/api\/attachments\/([0-9a-f-]{36})\/raw$/i);
    return match ? match[1]! : null;
}

function cleanAttachmentMetadata(raw: unknown): Record<string, unknown> | undefined {
    if (!isRecord(raw)) return undefined;
    const out: Record<string, unknown> = {};
    if (typeof raw.filename === 'string' && raw.filename.trim()) out.filename = raw.filename.trim().slice(0, 255);
    if (isUuid(raw.attachmentId)) out.attachmentId = raw.attachmentId;
    return Object.keys(out).length ? out : undefined;
}

function isToolPartType(type: unknown): type is string {
    return typeof type === 'string' && (type === 'dynamic-tool' || type.startsWith('tool-'));
}

function toolPartName(part: Record<string, unknown>): string {
    const type = typeof part.type === 'string' ? part.type : '';
    if (type === 'dynamic-tool') return typeof part.toolName === 'string' ? part.toolName : '';
    if (type.startsWith('tool-')) return type.slice('tool-'.length);
    return '';
}

function mediaTypeFromDataUrl(url: string): string {
    const match = /^data:([^;,]+)/i.exec(url);
    return match?.[1] ?? '';
}

/**
 * 清洗并归一用户消息 parts（AI SDK UIMessage parts）：
 * - 仅保留 text 与 file 两类 part（file 支持站内附件路径 / http(s) / data URL）；
 * - 校验 URL 白名单，清洗 filename 与 metadata（仅保留 filename 与合法 attachmentId）。
 */
function sanitizeUserParts(parts: unknown): unknown[] {
    if (!Array.isArray(parts)) return [];
    const out: unknown[] = [];
    for (const raw of parts) {
        if (!isRecord(raw)) continue;
        if (raw.type === 'text') {
            if (typeof raw.text !== 'string' || !raw.text) continue;
            out.push({ type: 'text', text: raw.text });
            continue;
        }
        if (raw.type !== 'file') continue;
        const url = typeof raw.url === 'string' ? raw.url.trim() : '';
        if (!url) continue;
        if (url.startsWith('/')) {
            if (!INTERNAL_ATTACHMENT_PATH.test(url)) continue;
        } else if (url.startsWith('data:')) {
            if (!/^data:[^,]*,/i.test(url)) continue;
        } else {
            try {
                const parsed = new URL(url);
                if (!['http:', 'https:'].includes(parsed.protocol)) continue;
            } catch {
                continue;
            }
        }
        let mediaType = typeof raw.mediaType === 'string' ? raw.mediaType.trim() : '';
        if (!mediaType && url.startsWith('data:')) mediaType = mediaTypeFromDataUrl(url);
        if (!mediaType) continue;
        const metadata = cleanAttachmentMetadata(raw.metadata);
        const rawFilename = typeof raw.filename === 'string' ? raw.filename.trim().slice(0, 255) : '';
        const filename = rawFilename || (typeof metadata?.filename === 'string' ? metadata.filename : '');
        const mergedMetadata = cleanAttachmentMetadata({
            ...(metadata ?? {}),
            ...(filename && !metadata?.filename ? { filename } : {}),
        });
        out.push({
            type: 'file',
            url,
            mediaType,
            ...(filename ? { filename } : {}),
            ...(mergedMetadata ? { metadata: mergedMetadata } : {}),
        });
    }
    return out;
}

function partAttachmentId(part: Record<string, unknown>): string | null {
    const url = typeof part.url === 'string' ? part.url : '';
    if (url.startsWith('/')) {
        const id = internalAttachmentId(url);
        if (id) return id;
    }
    const metadata = part.metadata;
    if (isRecord(metadata) && isUuid(metadata.attachmentId)) {
        return metadata.attachmentId;
    }
    return null;
}

export function collectInternalAttachmentIds(parts: unknown[]): string[] {
    const ids: string[] = [];
    for (const raw of parts) {
        if (!isRecord(raw) || raw.type !== 'file') continue;
        const id = partAttachmentId(raw);
        if (id) ids.push(id);
    }
    return ids;
}

async function ownedAttachmentIds(ids: string[], userId: string): Promise<Set<string>> {
    const unique = [...new Set(ids)].slice(0, MAX_ATTACHMENT_REFS);
    if (!unique.length) return new Set();
    const rows = await db
        .select({ id: attachmentsTable.id })
        .from(attachmentsTable)
        .where(and(inArray(attachmentsTable.id, unique), eq(attachmentsTable.userId, userId)));
    return new Set(rows.map((row) => row.id));
}

export function dropUnownedAttachmentRefs(parts: unknown[], owned: Set<string>): unknown[] {
    const out: unknown[] = [];
    for (const raw of parts) {
        if (!isRecord(raw) || raw.type !== 'file') {
            out.push(raw);
            continue;
        }
        const url = typeof raw.url === 'string' ? raw.url : '';
        if (url.startsWith('/')) {
            const id = internalAttachmentId(url);
            if (id && owned.has(id)) out.push(raw);
            continue;
        }
        // 外链/公开桶 URL 若附带 metadata.attachmentId，也必须属于当前用户；
        // 归属不符时剥离该 attachmentId，防止借外部 URL 伪造他人 attachmentId 读取私密附件。
        const metadata = isRecord(raw.metadata) ? raw.metadata : null;
        if (metadata && typeof metadata.attachmentId === 'string' && !owned.has(metadata.attachmentId)) {
            const { attachmentId: _dropped, ...restMeta } = metadata;
            if (Object.keys(restMeta).length) out.push({ ...raw, metadata: restMeta });
            else out.push({ ...raw, metadata: undefined });
            continue;
        }
        out.push(raw);
    }
    return out;
}

function partsToText(parts: unknown): string {
    if (!Array.isArray(parts)) return '';
    return parts
        .filter((part): part is { type: 'text'; text: string } => isRecord(part) && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('');
}

/** 判断 parts 是否包含可展示/可落库的实质内容（忽略 step-start 等纯边界标记） */
function hasMeaningfulParts(parts: ReadonlyArray<unknown>): boolean {
    return parts.some((part) => {
        if (!isRecord(part)) return false;
        if (part.type === 'step-start') return false;
        if (part.type === 'text' || part.type === 'reasoning') return typeof part.text === 'string' && part.text.trim().length > 0;
        return true;
    });
}

/** 单条消息里文本/工具载荷的字符数（内联媒体不计入字符预算，由附件总字节预算单独约束） */
export function estimateMessageChars(parts: unknown): number {
    if (!Array.isArray(parts)) return 0;
    let total = 0;
    for (const raw of parts) {
        if (!isRecord(raw)) continue;
        if ((raw.type === 'text' || raw.type === 'reasoning') && typeof raw.text === 'string') {
            total += raw.text.length;
        } else if (isToolPartType(raw.type)) {
            if (typeof raw.output === 'string') total += raw.output.length;
            else if (raw.output !== undefined && raw.output !== null) {
                try {
                    total += JSON.stringify(raw.output)?.length ?? 0;
                } catch {
                    // 不可序列化的输出不计入预算
                }
            }
            if (typeof raw.errorText === 'string') total += raw.errorText.length;
        }
    }
    return total;
}

/**
 * 按字符预算从后往前保留最近的消息，并保证窗口从一条用户消息开始：
 * 早期工具调用/结果被截断在半截会让模型看到孤立的 tool-result，供应商会直接报 400。
 * 最后一条消息无论多大都保留（它已通过单条上限校验）。
 */
export function trimWindowToBudget<T extends { role: string; parts: unknown }>(messages: T[], budgetChars = MAX_CONTEXT_CHARS): T[] {
    if (!messages.length) return messages;
    let total = 0;
    let start = messages.length;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
        const msg = messages[i]!;
        const size = estimateMessageChars(msg.parts);
        if (start < messages.length && total + size > budgetChars) break;
        total += size;
        start = i;
    }
    while (start < messages.length && messages[start]?.role !== 'user') start += 1;
    return start < messages.length ? messages.slice(start) : messages.slice(-1);
}

/** 导出给冒烟测试的对话边界常量 */
export const CHAT_LIMITS = {
    maxContextChars: MAX_CONTEXT_CHARS,
    maxUserTextChars: MAX_USER_TEXT_CHARS,
    maxConcurrentStreams: MAX_CONCURRENT_CHAT_STREAMS,
} as const;

/**
 * 每用户并发对话流闸门（进程内计数）。单机多实例部署下每实例各自计数，
 * 仅用于防止单用户在一个实例上同时开几十条流把连接池与上游配额耗尽，不承担全局限流职责。
 */
const activeChatStreams = new Map<string, number>();

function acquireChatStreamSlot(userId: string): (() => void) | null {
    const active = activeChatStreams.get(userId) ?? 0;
    if (active >= MAX_CONCURRENT_CHAT_STREAMS) return null;
    activeChatStreams.set(userId, active + 1);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const next = (activeChatStreams.get(userId) ?? 1) - 1;
        if (next <= 0) activeChatStreams.delete(userId);
        else activeChatStreams.set(userId, next);
    };
}

function attachmentPlaceholder(part: { filename?: string; mimeType?: string }) {
    return {
        type: 'text' as const,
        text: `[用户附带了文件：${part.filename || '未命名'}（${part.mimeType || '未知类型'}）]`,
    };
}

/**
 * 将上下文窗口中的附件引用解析为模型可消费的 UI parts：
 * - 仅窗口内最后一条用户消息内联图片/文档正文；
 * - 历史消息的 `/api/...` 附件引用统一转文本占位摘要；
 * - 整轮附件读取受 MAX_ATTACHMENT_TOTAL_BYTES 总预算约束；
 * - 多附件按上限并发读取，复用 resolvedCache。
 * 返回值随后交给 AI SDK `convertToModelMessages` 转成模型消息。
 */
async function resolveWindowUiMessages(windowMessages: { id: string; role: string; parts: unknown }[], userId: string): Promise<UIMessage[]> {
    const lastUserIndex = (() => {
        for (let i = windowMessages.length - 1; i >= 0; i -= 1) {
            if (windowMessages[i]?.role === 'user') return i;
        }
        return -1;
    })();

    const allIds = new Set<string>();
    for (const msg of windowMessages) {
        if (!Array.isArray(msg.parts)) continue;
        for (const id of collectInternalAttachmentIds(msg.parts)) allIds.add(id);
    }

    const rowMap = new Map<string, typeof attachmentsTable.$inferSelect>();
    let configMap = new Map<string, ReturnType<typeof pickStorageConfig>>();
    if (allIds.size > 0 && lastUserIndex >= 0) {
        const rows = await db
            .select()
            .from(attachmentsTable)
            .where(and(eq(attachmentsTable.userId, userId), inArray(attachmentsTable.id, [...allIds].slice(0, MAX_ATTACHMENT_REFS))));
        for (const row of rows) rowMap.set(row.id, row);
        configMap = await resolveStorageConfigMap(rows.map((r) => r.storageConfigId));
    }

    let remainingBudget = MAX_ATTACHMENT_TOTAL_BYTES;
    const resolvedCache = new Map<string, Record<string, unknown> | null>();
    const inFlight = new Map<string, Promise<Record<string, unknown> | null>>();

    const resolveAttachment = (attachId: string): Promise<Record<string, unknown> | null> => {
        if (resolvedCache.has(attachId)) return Promise.resolve(resolvedCache.get(attachId)!);
        const existing = inFlight.get(attachId);
        if (existing) return existing;

        const work = (async (): Promise<Record<string, unknown> | null> => {
            const row = rowMap.get(attachId);
            const config = row ? pickStorageConfig(configMap, row.storageConfigId) : null;
            if (!row || !config) return null;
            const mimeType = row.mimeType || 'application/octet-stream';
            const isImage = mimeType.startsWith('image/');
            const isDoc = !isImage && isExtractableDocument(row.filename, mimeType);
            if (!isImage && !isDoc) return null;

            const singleLimit = isImage ? MAX_MODEL_IMAGE_BYTES : MAX_MODEL_DOC_BYTES;
            if (row.size > singleLimit) return null;
            // 在发起对象存储读取前先同步预留字节预算，避免并发 Promise.all 同时读到旧预算而突破 8MB 总上限；
            // 读取完成后按真实字节数差额退回。
            const reserveBytes = row.size > 0 ? Math.min(row.size, singleLimit) : singleLimit;
            if (reserveBytes > remainingBudget) return null;
            remainingBudget -= reserveBytes;
            let actualBytes = 0;

            try {
                const read = await getObjectBounded(config, row.objectKey, reserveBytes);
                actualBytes = read?.buffer.byteLength ?? 0;
                if (!read || !actualBytes) return null;
                if (isImage) {
                    const imagePart = {
                        type: 'file',
                        url: `data:${mimeType};base64,${read.buffer.toString('base64')}`,
                        mediaType: mimeType,
                        filename: row.filename,
                    };
                    resolvedCache.set(attachId, imagePart);
                    return imagePart;
                }
                try {
                    const parsed = extractDocumentText(read.buffer, { filename: row.filename, mimeType });
                    const textBody = parsed.text.trim().slice(0, MAX_MODEL_DOC_CHARS);
                    if (textBody) {
                        const docPart = { type: 'text', text: `[附件 ${row.filename} 内容]\n${textBody}` };
                        resolvedCache.set(attachId, docPart);
                        return docPart;
                    }
                } catch (error) {
                    logger.warn('chat.attachment_parse_failed', { attachmentId: attachId, ...errorLogFields(error) });
                }
                return null;
            } catch (error) {
                logger.warn('chat.attachment_read_failed', { attachmentId: attachId, ...errorLogFields(error) });
                return null;
            } finally {
                remainingBudget += reserveBytes - actualBytes;
            }
        })().finally(() => {
            inFlight.delete(attachId);
        });

        inFlight.set(attachId, work);
        return work;
    };

    const resolveSinglePart = async (part: unknown, isLatestUserMessage: boolean): Promise<unknown> => {
        if (!isRecord(part) || part.type !== 'file') return part;
        const url = typeof part.url === 'string' ? part.url : '';
        if (!url) return part;
        const metadata = isRecord(part.metadata) ? part.metadata : {};
        const filename =
            typeof part.filename === 'string' && part.filename ? part.filename : typeof metadata.filename === 'string' ? metadata.filename : undefined;
        const rawMediaType = typeof part.mediaType === 'string' ? part.mediaType : '';
        const mimeType = rawMediaType || (url.startsWith('data:') ? mediaTypeFromDataUrl(url) : undefined);
        const attachId = partAttachmentId(part);

        if (attachId) {
            // 历史消息的站内附件（含公开桶 URL）一律转文本占位，避免重复拉取与上下文膨胀
            if (!isLatestUserMessage) return attachmentPlaceholder({ filename, mimeType });
            const resolved = await resolveAttachment(attachId);
            if (resolved) return resolved;
            // 公开桶大图超内联上限时允许退回原图片 URL，文档与私有桶地址均降级为文本占位
            if (!url.startsWith('/api/') && mimeType?.startsWith('image/')) return part;
            return attachmentPlaceholder({ filename, mimeType });
        }
        if (url.startsWith('/api/')) return attachmentPlaceholder({ filename, mimeType });
        // 外部 URL / 内联 data：图片可由 OpenAI 兼容端点直接消费，文档一律转占位避免云端适配器抛错
        if (!mimeType?.startsWith('image/')) return attachmentPlaceholder({ filename, mimeType });
        return part;
    };

    const resolvedPerMessage = await Promise.all(
        windowMessages.map((msg, index) => {
            const rawParts = Array.isArray(msg.parts) ? msg.parts : [];
            const isLatestUserMessage = index === lastUserIndex;
            return Promise.all(rawParts.map((part) => resolveSinglePart(part, isLatestUserMessage)));
        }),
    );

    return windowMessages.map((msg, idx) => {
        const rawParts = resolvedPerMessage[idx] ?? [];
        if (msg.role === 'assistant') {
            // 过滤为 AI SDK convertToModelMessages 支持的助手分片，且只保留已有终态结果的工具调用，避免缺 tool-result 报错
            const parts: unknown[] = [];
            for (const raw of rawParts) {
                if (!isRecord(raw)) continue;
                const type = typeof raw.type === 'string' ? raw.type : '';
                if ((type === 'text' || type === 'reasoning') && typeof raw.text === 'string') parts.push(raw);
                else if ((type === 'file' || type === 'reasoning-file') && typeof raw.url === 'string' && typeof raw.mediaType === 'string') parts.push(raw);
                else if (type === 'step-start') parts.push(raw);
                else if (
                    isToolPartType(type) &&
                    typeof raw.toolCallId === 'string' &&
                    toolPartName(raw) &&
                    (raw.state === 'output-available' || raw.state === 'output-error' || raw.state === 'output-denied')
                ) {
                    parts.push(raw);
                }
            }
            return { id: msg.id, role: 'assistant', parts } as unknown as UIMessage;
        }
        if (msg.role === 'user') {
            const parts: unknown[] = [];
            for (const raw of rawParts) {
                if (!isRecord(raw)) continue;
                const type = typeof raw.type === 'string' ? raw.type : '';
                if (type === 'text' && typeof raw.text === 'string' && raw.text) parts.push(raw);
                else if (type === 'file' && typeof raw.url === 'string' && typeof raw.mediaType === 'string') parts.push(raw);
            }
            return { id: msg.id, role: 'user', parts } as unknown as UIMessage;
        }
        return { id: msg.id, role: 'system', parts: rawParts } as unknown as UIMessage;
    });
}

/** 为服务端工具统一加 30 秒执行预算（并联动请求/运行 abortSignal） */
function withToolTimeout(tools: ToolSet): ToolSet {
    const wrapped: Record<string, Tool> = {};
    for (const [name, tool] of Object.entries(tools)) {
        const execute = tool.execute;
        if (typeof execute !== 'function') {
            wrapped[name] = tool as Tool;
            continue;
        }
        wrapped[name] = {
            ...tool,
            execute: async (args: unknown, context: { abortSignal?: AbortSignal } | undefined) => {
                const controller = new AbortController();
                const timeoutError = Object.assign(new Error(TOOL_TIMEOUT_ERROR), { name: 'TimeoutError' });
                const timer = setTimeout(() => controller.abort(timeoutError), TOOL_TIMEOUT_MS);
                const parentSignal = context?.abortSignal;
                const onParentAbort = () => controller.abort(parentSignal?.reason);
                if (parentSignal) {
                    if (parentSignal.aborted) controller.abort(parentSignal.reason);
                    else parentSignal.addEventListener('abort', onParentAbort, { once: true });
                }
                const abortPromise = new Promise<never>((_, reject) => {
                    const fail = () => {
                        const reason = controller.signal.reason;
                        reject(reason instanceof Error ? reason : new Error('工具执行已取消'));
                    };
                    if (controller.signal.aborted) fail();
                    else controller.signal.addEventListener('abort', fail, { once: true });
                });
                // 竞速落败后底层 promise 仍可能 reject，先接住避免 unhandledRejection
                abortPromise.catch(() => undefined);
                try {
                    const toolContext = { ...(context ?? {}), abortSignal: controller.signal };
                    return await Promise.race([Promise.resolve(execute(args, toolContext as Parameters<typeof execute>[1])), abortPromise]);
                } finally {
                    clearTimeout(timer);
                    parentSignal?.removeEventListener('abort', onParentAbort);
                }
            },
        } as unknown as Tool;
    }
    return wrapped as ToolSet;
}

/** 把外部请求的 AbortSignal 联动到内部 controller；返回清理函数 */
function linkRequestAbort(request: Request, controller: AbortController): () => void {
    const onAbort = () => controller.abort(request.signal.reason);
    if (request.signal.aborted) controller.abort(request.signal.reason);
    else request.signal.addEventListener('abort', onAbort, { once: true });
    return () => request.signal.removeEventListener('abort', onAbort);
}

function isTimeoutReason(reason: unknown): boolean {
    if (typeof reason === 'string') return /timeout/i.test(reason);
    if (isRecord(reason)) {
        if (reason.name === 'TimeoutError') return true;
        if (typeof reason.message === 'string' && /timeout|超时/i.test(reason.message)) return true;
    }
    return false;
}

function formatClientStreamError(error: unknown): string {
    if (typeof error === 'string') {
        if (error.includes(TOOL_TIMEOUT_ERROR) || /timeout/i.test(error)) return TIMEOUT_CHAT_ERROR;
        return GENERIC_CHAT_ERROR;
    }
    if (error instanceof Error) {
        if (error.message.includes('工具执行超时')) return TOOL_TIMEOUT_ERROR;
        if (error.name === 'TimeoutError' || /timeout|超时/i.test(error.message)) return TIMEOUT_CHAT_ERROR;
    }
    if (isTimeoutReason(error)) return TIMEOUT_CHAT_ERROR;
    return GENERIC_CHAT_ERROR;
}

interface SanitizedUserMessage {
    id: string;
    wireId: string | null;
    clientMessageId: string | null;
    parts: unknown[];
}

/** 阶段 1：解析并校验请求体、本轮用户消息、附件归属与文本长度上限 */
async function parseChatRequestInput(c: ApiContext, userId: string) {
    const contentLength = Number(c.req.header('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_CHAT_BODY_BYTES) {
        throw createApiError({ statusCode: 413, statusMessage: '请求体过大（上限 512KB 消息内容）' });
    }

    const rawBody = await readCappedJsonBody<unknown>(c, MAX_CHAT_BODY_BYTES);
    if (!isRecord(rawBody)) {
        throw createApiError({ statusCode: 400, statusMessage: '请求格式无效，请刷新页面后重试' });
    }
    const agentId = typeof rawBody.agentId === 'string' ? rawBody.agentId : '';
    const conversationId = typeof rawBody.conversationId === 'string' ? rawBody.conversationId : '';
    const rawMessages = Array.isArray(rawBody.messages) ? rawBody.messages : [];

    if (!agentId || !rawMessages.length) {
        throw createApiError({ statusCode: 400, statusMessage: 'agentId 与 messages 必填' });
    }
    if (conversationId && !isUuid(conversationId)) {
        throw createApiError({ statusCode: 400, statusMessage: 'conversationId 非法' });
    }

    // 输入边界：仅采信本轮用户输入（最后一条非用户消息之后）；客户端回传的整段历史一律以服务端库为准，
    // 避免历史消息被当作新消息重复落库。消息主键一律由服务端生成，客户端 id 仅作为会话内幂等键。
    let lastNonUserIndex = -1;
    for (let i = rawMessages.length - 1; i >= 0; i -= 1) {
        const msg = rawMessages[i];
        if (!isRecord(msg) || msg.role !== 'user') {
            lastNonUserIndex = i;
            break;
        }
    }
    const trailingUsers = rawMessages.slice(lastNonUserIndex + 1).filter((m) => isRecord(m) && m.role === 'user');
    const incomingUsers = (lastNonUserIndex === -1 ? trailingUsers.slice(-1) : trailingUsers).slice(-MAX_MESSAGES_PER_REQUEST);

    const candidateMessages = incomingUsers
        .map((m) => {
            const record = isRecord(m) ? m : {};
            const rawId = typeof record.id === 'string' ? record.id.trim() : '';
            return {
                id: crypto.randomUUID(),
                wireId: rawId || null,
                clientMessageId: rawId && CLIENT_MESSAGE_ID_RE.test(rawId) ? rawId : null,
                parts: sanitizeUserParts(record.parts),
            };
        })
        .filter((m) => m.parts.length);

    const owned = await ownedAttachmentIds(
        candidateMessages.flatMap((m) => collectInternalAttachmentIds(m.parts)),
        userId,
    );
    const userMessages: SanitizedUserMessage[] = candidateMessages
        .map((m) => ({
            id: m.id,
            wireId: m.wireId,
            clientMessageId: m.clientMessageId,
            parts: dropUnownedAttachmentRefs(m.parts, owned),
        }))
        .filter((m) => m.parts.length);

    if (!userMessages.length) {
        throw createApiError({ statusCode: 400, statusMessage: '没有可落库的用户消息内容' });
    }
    // 单条文本上限：一条几十万字的输入会把上下文预算全部吃掉，同会话的历史全部被裁掉且拖慢整轮生成
    for (const message of userMessages) {
        const text = partsToText(message.parts);
        if (text.length > MAX_USER_TEXT_CHARS) {
            throw createApiError({ statusCode: 413, statusMessage: `单条消息文本不能超过 ${MAX_USER_TEXT_CHARS} 字符，请拆分后分开发送` });
        }
    }

    return { agentId, conversationId, userMessages };
}

/** 阶段 2：校验智能体、会话归属、已存在消息幂等集合并预检模型（全部位于扣配额之前） */
async function resolveChatTargets(agentId: string, conversationId: string, userId: string, userMessages: SanitizedUserMessage[]) {
    const [agent] = await db.select().from(agents).where(eq(agents.id, agentId));
    if (!agent || !agent.enabled) {
        throw createApiError({ statusCode: 404, statusMessage: '智能体不存在或未启用' });
    }

    const existingConv = conversationId ? (await db.select().from(conversations).where(eq(conversations.id, conversationId)))[0] : undefined;
    if (conversationId && !existingConv) {
        throw createApiError({ statusCode: 404, statusMessage: '会话不存在' });
    }
    if (existingConv) {
        if (existingConv.userId !== userId) {
            throw createApiError({ statusCode: 403, statusMessage: '无权访问该会话' });
        }
        if (existingConv.agentId !== agentId) {
            throw createApiError({ statusCode: 400, statusMessage: 'conversationId 与 agentId 不匹配，请新建会话后再切换智能体' });
        }
    }

    // 重放/重试时最后一条用户消息可能已入库：保持其作为本轮模型输入，但落库阶段不再重复插入。
    const existingMessageIds = new Set<string>();
    if (existingConv) {
        const wireIds = userMessages.map((m) => m.wireId).filter((id): id is string => Boolean(id));
        if (wireIds.length) {
            const existingRows = await db
                .select({ id: messagesTable.id, clientMessageId: messagesTable.clientMessageId })
                .from(messagesTable)
                .where(
                    and(
                        eq(messagesTable.conversationId, existingConv.id),
                        or(inArray(messagesTable.id, wireIds), inArray(messagesTable.clientMessageId, wireIds)),
                    ),
                );
            for (const r of existingRows) {
                existingMessageIds.add(r.id);
                if (r.clientMessageId) existingMessageIds.add(r.clientMessageId);
            }
        }
    }

    const { model } = await resolveModel(agent.providerId, agent.model);
    return { agent, existingConv, existingMessageIds, model };
}

/** 阶段 3：并发加载智能体挂载的 Skills / Tools / 知识库 / MCP 列表 */
async function loadAgentCapabilities(agentId: string) {
    const [boundSkills, boundTools, kbRows, mcpRows] = await Promise.all([
        db
            .select({
                id: skills.id,
                name: skills.name,
                description: skills.description,
                instructions: skills.instructions,
                enabled: skills.enabled,
            })
            .from(agentSkills)
            .innerJoin(skills, eq(skills.id, agentSkills.skillId))
            .where(and(eq(agentSkills.agentId, agentId), eq(skills.enabled, true))),
        db
            .select({ tool: toolsTable })
            .from(agentTools)
            .innerJoin(toolsTable, eq(toolsTable.id, agentTools.toolId))
            .where(and(eq(agentTools.agentId, agentId), eq(toolsTable.enabled, true))),
        db.select({ kbId: agentKnowledgeBases.kbId }).from(agentKnowledgeBases).where(eq(agentKnowledgeBases.agentId, agentId)),
        db.select({ mcpServerId: agentMcpServers.mcpServerId }).from(agentMcpServers).where(eq(agentMcpServers.agentId, agentId)),
    ]);
    return {
        boundSkills,
        boundTools,
        boundKbIds: kbRows.map((r) => r.kbId),
        boundMcpIds: mcpRows.map((r) => r.mcpServerId),
    };
}

/** 阶段 4：建会话或自动补全标题，并幂等落库本轮用户消息 */
async function ensureConversationAndPersistUsers(
    existingConv: typeof conversations.$inferSelect | undefined,
    userId: string,
    agentId: string,
    userMessages: SanitizedUserMessage[],
    existingMessageIds: Set<string>,
) {
    let row = existingConv;
    const lastUserText = partsToText(userMessages[userMessages.length - 1]?.parts);
    if (!row) {
        const [created] = await db
            .insert(conversations)
            .values({
                id: crypto.randomUUID(),
                userId,
                agentId,
                title: lastUserText.slice(0, 30) || '新对话',
            })
            .returning();
        row = created;
    } else if ((row.title === '新对话' || !row.title) && lastUserText.trim()) {
        const autoTitle = lastUserText.trim().slice(0, 30);
        await db.update(conversations).set({ title: autoTitle, updatedAt: new Date() }).where(eq(conversations.id, row.id));
        row.title = autoTitle;
    }
    const conversation = row!;

    const rowsToInsert = userMessages
        .filter((m) => !m.wireId || !existingMessageIds.has(m.wireId))
        .map((m) => ({
            id: m.id,
            conversationId: conversation.id,
            role: 'user' as const,
            parts: m.parts,
            clientMessageId: m.clientMessageId,
        }));
    await db.transaction(async (tx) => {
        if (rowsToInsert.length) await tx.insert(messagesTable).values(rowsToInsert).onConflictDoNothing();
        await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversation.id));
    });

    return { conversation, lastUserText };
}

/** 阶段 5：加载最近窗口消息，压缩早期工具结果并按总字符预算裁剪 */
async function prepareConversationWindow(conversationId: string) {
    const windowed = (
        await db
            .select({ id: messagesTable.id, role: messagesTable.role, parts: messagesTable.parts })
            .from(messagesTable)
            .where(eq(messagesTable.conversationId, conversationId))
            .orderBy(desc(messagesTable.seq))
            .limit(MAX_CONTEXT_MESSAGES)
    ).reverse();

    let startIndex = 0;
    while (startIndex < windowed.length && windowed[startIndex]?.role !== 'user') {
        startIndex++;
    }
    const trimmedWindow = startIndex < windowed.length ? windowed.slice(startIndex) : windowed;

    const MAX_HISTORICAL_TOOL_OUTPUT = 800;
    const historyLength = trimmedWindow.length;
    const compressedWindow = trimmedWindow.map((m, idx) => {
        if (idx >= historyLength - 2) return m;
        const parts = (m.parts as unknown[] | undefined)?.map((part) => {
            if (!isRecord(part)) return part;
            if (isToolPartType(part.type) && typeof part.output === 'string' && part.output.length > MAX_HISTORICAL_TOOL_OUTPUT) {
                return { ...part, output: part.output.slice(0, MAX_HISTORICAL_TOOL_OUTPUT) + '\n...[早期工具结果已压缩]' };
            }
            if (typeof part.errorText === 'string' && part.errorText.length > MAX_HISTORICAL_TOOL_OUTPUT) {
                return { ...part, errorText: part.errorText.slice(0, MAX_HISTORICAL_TOOL_OUTPUT) + '\n...[早期工具结果已压缩]' };
            }
            return part;
        });
        return { ...m, parts };
    });

    // 压缩早期工具输出后，再按总字符预算从最早的消息开始整条裁剪（保持窗口从用户消息开始）
    return { trimmedWindow, optimizedWindow: trimWindowToBudget(compressedWindow) };
}

/** 阶段 6：按需扩展指代词查询词并检索绑定知识库上下文 */
async function loadKnowledgeContext(
    boundKbIds: string[],
    lastUserText: string,
    trimmedWindow: Array<{ role: string; parts: unknown }>,
    conversationId: string,
): Promise<string | null> {
    if (!boundKbIds.length || !lastUserText.trim()) return null;
    try {
        let searchKeyword = lastUserText.trim();
        const isShortOrAnaphoric = searchKeyword.length < 15 || /(它|他|她|这|那|其|上面|前面|上述|这个|那个)/.test(searchKeyword);
        if (isShortOrAnaphoric && trimmedWindow.length > 1) {
            const prevUserMsg = [...trimmedWindow]
                .slice(0, -1)
                .reverse()
                .find((m) => m.role === 'user');
            const prevText = partsToText(prevUserMsg?.parts).trim();
            if (prevText) searchKeyword = `${prevText} ${searchKeyword}`;
        }
        const { context, hits } = await retrieveContext(boundKbIds, searchKeyword);
        return context && hits.length > 0 ? context : null;
    } catch (error) {
        logger.error('chat.rag_retrieve_failed', { conversationId, ...errorLogFields(error) });
        return null;
    }
}

export async function handlePostChat(c: ApiContext) {
    const session = await requireUser(c);

    // 1. 分布式限流：每用户每分钟最多 30 次请求（防刷并隔离后续库查询/枚举）
    const limited = await rateLimit(`chat:${session.user.id}`, 30, 60_000);
    if (!limited.ok) {
        throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
    }

    const { agentId, conversationId, userMessages } = await parseChatRequestInput(c, session.user.id);
    const { agent, existingConv, existingMessageIds, model } = await resolveChatTargets(agentId, conversationId, session.user.id, userMessages);

    // 2. 先占一个并发流名额（放在扣额、建会话、落库与 RAG 检索之前）：
    // 超限直接 429，不误扣用户配额、不残留空会话与未回复消息、不浪费嵌入调用。
    const releaseStreamSlot = acquireChatStreamSlot(session.user.id);
    if (!releaseStreamSlot) {
        throw createApiError({
            statusCode: 429,
            statusMessage: `同时进行的对话过多（最多 ${MAX_CONCURRENT_CHAT_STREAMS} 条），请等待当前回复结束或先停止再发送`,
        });
    }

    let mcpConnections: Awaited<ReturnType<typeof connectEnabledMcpServers>> = [];
    let mcpClosed = false;
    const closeMcpOnce = () => {
        if (mcpClosed) return Promise.resolve();
        mcpClosed = true;
        return closeMcpConnections(mcpConnections);
    };
    let unlinkRequestAbort: (() => void) | null = null;
    let released = false;
    const releaseResources = async () => {
        if (released) return;
        released = true;
        unlinkRequestAbort?.();
        await closeMcpOnce();
        releaseStreamSlot();
    };

    try {
        // 3. 原子消耗当日对话配额（超限直接抛出 402）
        await consumeChatQuota(session.user.id);

        const { boundSkills, boundTools, boundKbIds, boundMcpIds } = await loadAgentCapabilities(agentId);
        const { conversation, lastUserText } = await ensureConversationAndPersistUsers(
            existingConv,
            session.user.id,
            agentId,
            userMessages,
            existingMessageIds,
        );
        const { trimmedWindow, optimizedWindow } = await prepareConversationWindow(conversation.id);
        const knowledgeContext = await loadKnowledgeContext(boundKbIds, lastUserText, trimmedWindow, conversation.id);

        // 4. 组装工具集与 MCP 连接
        let allTools: ToolSet = buildToolSet(boundTools.map((r) => r.tool));
        // 自配置工具会把模型输出直接写进智能体、技能、工具等全局配置并立即对所有用户生效：
        // 提示词注入可以借它改写任何智能体，所以只对管理员会话开放（agent.selfConfig 是开关，角色是闸门）
        if (agent.selfConfig && session.user.role === 'admin') {
            allTools['self-config'] = buildSelfConfigTool(agentId) as ToolSet[string];
        }
        mcpConnections = await connectEnabledMcpServers(boundMcpIds);
        if (mcpConnections.length) allTools = mergeMcpTools(allTools, mcpConnections);
        allTools = withToolTimeout(allTools);

        const abortController = new AbortController();
        unlinkRequestAbort = linkRequestAbort(c.req.raw, abortController);

        const toolSummary = [
            ...boundTools.map((r) => `- ${r.tool.name}（${r.tool.type === 'http' ? 'HTTP 工具' : '内置工具'}）：${r.tool.description}`),
            ...mcpConnections.map((conn) => `- [MCP] ${conn.serverName}`),
        ].join('\n');
        const system = buildSystemPrompt(agent, boundSkills, knowledgeContext, toolSummary.trim() ? toolSummary : null, {
            name: session.user.name,
            role: session.user.role,
        });

        const resolution = await resolveWindowUiMessages(optimizedWindow, session.user.id);
        const modelMessages = await convertToModelMessages(resolution, { ignoreIncompleteToolCalls: true });

        const assistantMessageId = crypto.randomUUID();
        let persisted = false;
        const persistAssistant = async (responseMessage: UIMessage | undefined) => {
            if (persisted) return;
            persisted = true;
            try {
                if (responseMessage && Array.isArray(responseMessage.parts) && hasMeaningfulParts(responseMessage.parts)) {
                    await db
                        .insert(messagesTable)
                        .values({
                            id: responseMessage.id || assistantMessageId,
                            conversationId: conversation.id,
                            role: 'assistant' as const,
                            parts: responseMessage.parts as unknown[],
                        })
                        .onConflictDoNothing();
                    await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversation.id));
                    if (abortController.signal.aborted) {
                        logger.info('chat.aborted_partial_saved', { conversationId: conversation.id });
                    }
                }
            } catch (error) {
                logger.error('chat.assistant_persist_failed', { conversationId: conversation.id, ...errorLogFields(error) });
            } finally {
                await releaseResources();
            }
        };

        const result = streamText({
            model,
            system: system || undefined,
            messages: modelMessages,
            tools: allTools,
            stopWhen: isStepCount(Math.max(1, agent.maxSteps ?? 6)),
            temperature: agent.temperature ?? undefined,
            maxOutputTokens: agent.maxTokens ?? undefined,
            abortSignal: abortController.signal,
            timeout: {
                firstChunkMs: FIRST_CHUNK_TIMEOUT_MS,
                chunkMs: CHUNK_TIMEOUT_MS,
                toolMs: TOOL_TIMEOUT_MS,
            },
            maxRetries: 0,
            onError: ({ error }) => {
                logger.error('chat.generate_failed', { conversationId: conversation.id, ...errorLogFields(error) });
            },
        });

        // 超时由 streamText 的 abort 事件收尾：把超时 abort 转成 error 分片，让客户端进入统一错误态并显示超时文案
        const timeoutMappedStream = result.stream.pipeThrough(
            new TransformStream<TextStreamPart<ToolSet>, TextStreamPart<ToolSet>>({
                transform(part, controller) {
                    if (part.type === 'abort' && isTimeoutReason(part.reason)) {
                        const timeoutError = Object.assign(new Error(TIMEOUT_CHAT_ERROR), { name: 'TimeoutError' });
                        logger.error('chat.generate_failed', { conversationId: conversation.id, ...errorLogFields(timeoutError) });
                        controller.enqueue({ type: 'error', error: timeoutError });
                        return;
                    }
                    controller.enqueue(part);
                },
            }),
        );

        const uiStream = toUIMessageStream<typeof allTools, UIMessage>({
            stream: timeoutMappedStream,
            tools: allTools,
            sendReasoning: true,
            sendStart: true,
            sendFinish: true,
            originalMessages: [],
            generateMessageId: () => assistantMessageId,
            onError: (error) => formatClientStreamError(error),
            onEnd: async ({ responseMessage }) => {
                await persistAssistant(responseMessage);
            },
        });

        const response = createUIMessageStreamResponse({
            headers: { 'x-conversation-id': conversation.id },
            stream: uiStream,
        });
        return response;
    } catch (error) {
        await releaseResources();
        throw error;
    }
}
