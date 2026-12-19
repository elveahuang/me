import {
    chat,
    chatParamsFromRequestBody,
    combineStrategies,
    maxIterations,
    StreamProcessor,
    toServerSentEventsResponse,
    untilFinishReason,
    type AnyServerTool,
    type StreamChunk,
    type UIMessage,
} from '@tanstack/ai';
import { and, desc, eq, inArray } from 'drizzle-orm';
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
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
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
    if (typeof raw.attachmentId === 'string' && UUID_RE.test(raw.attachmentId)) out.attachmentId = raw.attachmentId;
    return Object.keys(out).length ? out : undefined;
}

/**
 * 把 AG-UI wire 用户消息（string 或 wire content parts）转为 TanStack UIMessage parts。
 * 客户端通过 uiMessagesToWire 序列化：
 * - 纯文本：content 为 string
 * - 多模态：content 为 [{ type:'text', text } | { type:'image'|'document', source, metadata }]
 */
function wireUserPartsToUiParts(content: unknown): unknown[] {
    if (typeof content === 'string') return content ? [{ type: 'text', content }] : [];
    if (!Array.isArray(content)) return [];
    const out: unknown[] = [];
    for (const raw of content) {
        if (!isRecord(raw)) continue;
        if (raw.type === 'text' && typeof raw.text === 'string') {
            if (raw.text) out.push({ type: 'text', content: raw.text });
            continue;
        }
        if ((raw.type === 'image' || raw.type === 'document') && isRecord(raw.source)) {
            const source = raw.source;
            if (typeof source.value !== 'string' || !source.value) continue;
            const sourceType = source.type === 'data' ? 'data' : source.type === 'url' ? 'url' : null;
            if (!sourceType) continue;
            out.push({
                type: raw.type,
                source: {
                    type: sourceType,
                    value: source.value,
                    ...(typeof source.mimeType === 'string' && source.mimeType ? { mimeType: source.mimeType } : {}),
                },
                ...(cleanAttachmentMetadata(raw.metadata) ? { metadata: cleanAttachmentMetadata(raw.metadata) } : {}),
            });
        }
    }
    return out;
}

function sanitizeUserParts(parts: unknown): unknown[] {
    if (!Array.isArray(parts)) return [];
    const out: unknown[] = [];
    for (const raw of parts) {
        if (!isRecord(raw)) continue;
        if (raw.type === 'text') {
            if (typeof raw.content !== 'string') continue;
            out.push({ type: 'text', content: raw.content });
            continue;
        }
        if (raw.type !== 'image' && raw.type !== 'document') continue;
        if (!isRecord(raw.source)) continue;
        const source = raw.source;
        if (typeof source.value !== 'string' || !source.value) continue;
        if (source.type === 'url') {
            if (source.value.startsWith('/')) {
                if (!INTERNAL_ATTACHMENT_PATH.test(source.value)) continue;
            } else {
                try {
                    const parsed = new URL(source.value);
                    if (!['http:', 'https:', 'data:'].includes(parsed.protocol)) continue;
                } catch {
                    continue;
                }
            }
        } else if (source.type === 'data') {
            if (typeof source.mimeType !== 'string' || !source.mimeType) continue;
        } else {
            continue;
        }
        const metadata = cleanAttachmentMetadata(raw.metadata);
        out.push({
            type: raw.type,
            source: {
                type: source.type,
                value: source.value,
                ...(typeof source.mimeType === 'string' && source.mimeType ? { mimeType: source.mimeType } : {}),
            },
            ...(metadata ? { metadata } : {}),
        });
    }
    return out;
}

function collectInternalAttachmentIds(parts: unknown[]): string[] {
    const ids: string[] = [];
    for (const raw of parts) {
        if (!isRecord(raw) || (raw.type !== 'image' && raw.type !== 'document')) continue;
        const source = raw.source;
        if (!isRecord(source) || typeof source.value !== 'string' || !source.value.startsWith('/')) continue;
        const id = internalAttachmentId(source.value);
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

function dropUnownedAttachmentRefs(parts: unknown[], owned: Set<string>): unknown[] {
    return parts.filter((raw) => {
        if (!isRecord(raw) || (raw.type !== 'image' && raw.type !== 'document')) return true;
        const source = raw.source;
        if (!isRecord(source) || typeof source.value !== 'string' || !source.value.startsWith('/')) return true;
        const id = internalAttachmentId(source.value);
        return id ? owned.has(id) : false;
    });
}

function partsToText(parts: unknown): string {
    if (!Array.isArray(parts)) return '';
    return parts
        .filter((part): part is { type: 'text'; content: string } => isRecord(part) && part.type === 'text' && typeof part.content === 'string')
        .map((part) => part.content)
        .join('');
}

/** 单条消息里文本/工具载荷的字符数（内联媒体不计入字符预算，由附件总字节预算单独约束） */
export function estimateMessageChars(parts: unknown): number {
    if (!Array.isArray(parts)) return 0;
    let total = 0;
    for (const raw of parts) {
        if (!isRecord(raw)) continue;
        if (raw.type === 'text' && typeof raw.content === 'string') total += raw.content.length;
        else if (raw.type === 'tool-call') {
            if (typeof raw.output === 'string') total += raw.output.length;
        } else if (raw.type === 'tool-result' && typeof raw.content === 'string') total += raw.content.length;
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
        content: `[用户附带了文件：${part.filename || '未命名'}（${part.mimeType || '未知类型'}）]`,
    };
}

/**
 * 将上下文窗口中的附件引用解析为模型可消费的 parts：
 * - 仅窗口内最后一条用户消息内联图片/文档正文；
 * - 历史消息的 `/api/...` 附件引用统一转文本占位摘要；
 * - 整轮附件读取受 MAX_ATTACHMENT_TOTAL_BYTES 总预算约束；
 * - 多附件按上限并发读取，复用 resolvedCache。
 */
async function resolveWindowModelParts(windowMessages: { role: string; parts: unknown }[], userId: string): Promise<unknown[][]> {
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
    const resolvedCache = new Map<string, unknown>();
    const pendingIds = new Set<string>();

    const resolveAttachment = async (attachId: string): Promise<unknown> => {
        if (resolvedCache.has(attachId)) return resolvedCache.get(attachId)!;
        if (pendingIds.has(attachId)) return null;
        pendingIds.add(attachId);
        try {
            const row = rowMap.get(attachId);
            const config = row ? pickStorageConfig(configMap, row.storageConfigId) : null;
            if (!row || !config) return null;
            const mimeType = row.mimeType || 'application/octet-stream';
            if (mimeType.startsWith('image/')) {
                if (row.size > MAX_MODEL_IMAGE_BYTES || remainingBudget <= 0) return null;
                const read = await getObjectBounded(config, row.objectKey, Math.min(MAX_MODEL_IMAGE_BYTES, remainingBudget));
                if (!read || !read.buffer.byteLength) return null;
                remainingBudget -= read.buffer.byteLength;
                const imagePart = {
                    type: 'image' as const,
                    source: {
                        type: 'data' as const,
                        value: read.buffer.toString('base64'),
                        mimeType,
                    },
                };
                resolvedCache.set(attachId, imagePart);
                return imagePart;
            }
            if (isExtractableDocument(row.filename, mimeType) && row.size <= MAX_MODEL_DOC_BYTES && remainingBudget > 0) {
                const read = await getObjectBounded(config, row.objectKey, Math.min(MAX_MODEL_DOC_BYTES, remainingBudget));
                if (read && read.buffer.byteLength) {
                    remainingBudget -= read.buffer.byteLength;
                    try {
                        const parsed = extractDocumentText(read.buffer, { filename: row.filename, mimeType });
                        const textBody = parsed.text.trim().slice(0, MAX_MODEL_DOC_CHARS);
                        if (textBody) {
                            const docPart = { type: 'text' as const, content: `[附件 ${row.filename} 内容]\n${textBody}` };
                            resolvedCache.set(attachId, docPart);
                            return docPart;
                        }
                    } catch (error) {
                        logger.warn('chat.attachment_parse_failed', { attachmentId: attachId, ...errorLogFields(error) });
                    }
                }
            }
            return null;
        } catch (error) {
            logger.warn('chat.attachment_read_failed', { attachmentId: attachId, ...errorLogFields(error) });
            return null;
        } finally {
            pendingIds.delete(attachId);
        }
    };

    const resolveSinglePart = async (part: unknown, isLatestUserMessage: boolean): Promise<unknown> => {
        if (!isRecord(part) || (part.type !== 'image' && part.type !== 'document')) return part;
        const source = part.source;
        if (!isRecord(source) || typeof source.value !== 'string') return part;
        const metadata = isRecord(part.metadata) ? part.metadata : {};
        const filename = typeof metadata.filename === 'string' ? metadata.filename : undefined;
        const mimeType = typeof source.mimeType === 'string' ? source.mimeType : undefined;
        if (!source.value.startsWith('/api/')) {
            // 外部 URL / 内联 data：图片可由 OpenAI 兼容端点直接消费，文档一律转占位避免云端适配器抛错
            if (part.type === 'document') return attachmentPlaceholder({ filename, mimeType });
            return part;
        }
        const attachId = internalAttachmentId(source.value);
        if (!attachId) return attachmentPlaceholder({ filename, mimeType });
        // 历史消息附件一律转文本占位：不读取并发中的 resolvedCache（否则同一附件是否内联取决于解析完成时序）
        if (!isLatestUserMessage) return attachmentPlaceholder({ filename, mimeType });
        const resolved = await resolveAttachment(attachId);
        if (resolved) return resolved;
        return attachmentPlaceholder({ filename, mimeType });
    };

    return Promise.all(
        windowMessages.map((msg, index) => {
            const rawParts = Array.isArray(msg.parts) ? msg.parts : [];
            const isLatestUserMessage = index === lastUserIndex;
            return Promise.all(rawParts.map((part) => resolveSinglePart(part, isLatestUserMessage)));
        }),
    );
}

/** 为服务端工具统一加 30 秒执行预算（并联动请求/运行 abortSignal） */
function withToolTimeout(tool: AnyServerTool): AnyServerTool {
    const execute = tool.execute;
    if (typeof execute !== 'function') return tool;
    return {
        ...tool,
        execute: async (args: unknown, context?: { abortSignal?: AbortSignal } & Record<string, unknown>) => {
            const controller = new AbortController();
            const timeoutError = Object.assign(new Error('工具执行超时，请稍后重试'), { name: 'TimeoutError' });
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
                return await Promise.race([Promise.resolve(execute(args, { ...(context ?? {}), abortSignal: controller.signal })), abortPromise]);
            } finally {
                clearTimeout(timer);
                parentSignal?.removeEventListener('abort', onParentAbort);
            }
        },
    } as AnyServerTool;
}

/** 把外部请求的 AbortSignal 联动到内部 controller；返回清理函数 */
function linkRequestAbort(request: Request, controller: AbortController): () => void {
    const onAbort = () => controller.abort(request.signal.reason);
    if (request.signal.aborted) controller.abort(request.signal.reason);
    else request.signal.addEventListener('abort', onAbort, { once: true });
    return () => request.signal.removeEventListener('abort', onAbort);
}

/**
 * 给 chat() 流加首块/块间超时与安全错误拦截：
 * - 首块前/相邻块等待超过预算即 abort 底层运行并抛出 TimeoutError；
 * - 上游 RUN_ERROR 的原始错误细节不直接下发客户端；
 * - 任何模型/引擎异常统一记录日志并转为 RUN_ERROR 事件，保证 SSE 正常收尾。
 */
async function* guardChatStream(
    source: AsyncIterable<StreamChunk>,
    abortController: AbortController,
    logFields: Record<string, unknown>,
): AsyncGenerator<StreamChunk> {
    const iterator = source[Symbol.asyncIterator]();
    let first = true;
    try {
        for (;;) {
            const timeoutMs = first ? FIRST_CHUNK_TIMEOUT_MS : CHUNK_TIMEOUT_MS;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const timeoutPromise = new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    const error = Object.assign(new Error('模型响应超时，请稍后重试'), { name: 'TimeoutError' });
                    abortController.abort(error);
                    reject(error);
                }, timeoutMs);
            });
            timeoutPromise.catch(() => undefined);
            let result: IteratorResult<StreamChunk>;
            try {
                result = await Promise.race([iterator.next(), timeoutPromise]);
            } finally {
                if (timer) clearTimeout(timer);
            }
            if (result.done) break;
            first = false;
            const chunk = result.value;
            if (chunk.type === 'RUN_ERROR') {
                logger.error('chat.generate_failed', { ...logFields, ...errorLogFields(new Error(chunk.message || 'RUN_ERROR')) });
                yield {
                    ...chunk,
                    message: GENERIC_CHAT_ERROR,
                    error: { message: GENERIC_CHAT_ERROR },
                } as StreamChunk;
                return;
            }
            yield chunk;
        }
    } catch (error) {
        const timeout = (error as { name?: string })?.name === 'TimeoutError';
        const message = timeout && error instanceof Error ? error.message : GENERIC_CHAT_ERROR;
        logger.error('chat.generate_failed', { ...logFields, ...errorLogFields(error) });
        yield {
            type: 'RUN_ERROR',
            message,
            timestamp: Date.now(),
            error: { message },
        } as StreamChunk;
    } finally {
        await Promise.resolve(iterator.return?.()).catch(() => undefined);
    }
}

export async function handlePostChat(c: ApiContext) {
    const session = await requireUser(c);

    // 1. 分布式限流：每用户每分钟最多 30 次请求（防刷并隔离后续库查询/枚举）
    const limited = await rateLimit(`chat:${session.user.id}`, 30, 60_000);
    if (!limited.ok) {
        throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
    }

    const contentLength = Number(c.req.header('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_CHAT_BODY_BYTES) {
        throw createApiError({ statusCode: 413, statusMessage: '请求体过大（上限 512KB 消息内容）' });
    }

    const rawBody = await readCappedJsonBody<unknown>(c, MAX_CHAT_BODY_BYTES);
    let params: Awaited<ReturnType<typeof chatParamsFromRequestBody>>;
    try {
        params = await chatParamsFromRequestBody(rawBody);
    } catch {
        throw createApiError({ statusCode: 400, statusMessage: '请求格式无效，请刷新页面后重试' });
    }
    const forwarded = params.forwardedProps ?? {};
    const agentId = typeof forwarded.agentId === 'string' ? forwarded.agentId : '';
    const conversationId = typeof forwarded.conversationId === 'string' ? forwarded.conversationId : '';

    if (!agentId) {
        throw createApiError({ statusCode: 400, statusMessage: 'agentId 与 messages 必填' });
    }
    if (conversationId && !UUID_RE.test(conversationId)) {
        throw createApiError({ statusCode: 400, statusMessage: 'conversationId 非法' });
    }

    // 输入边界：仅采信本轮用户输入（最后一条非用户消息之后）；客户端回传的整段历史一律以服务端库为准，
    // 避免历史消息被当作新消息重复落库。消息主键一律由服务端生成，客户端 id 仅作为会话内幂等键。
    let lastNonUserIndex = -1;
    for (let i = params.messages.length - 1; i >= 0; i -= 1) {
        if (params.messages[i]?.role !== 'user') {
            lastNonUserIndex = i;
            break;
        }
    }
    const trailingUsers = params.messages.slice(lastNonUserIndex + 1).filter((m) => m.role === 'user');
    const incomingUsers = (lastNonUserIndex === -1 ? trailingUsers.slice(-1) : trailingUsers).slice(-MAX_MESSAGES_PER_REQUEST) as unknown as Array<{
        id?: unknown;
        content?: unknown;
    }>;
    const candidateMessages = incomingUsers
        .map((m) => {
            const rawId = typeof m.id === 'string' ? m.id.trim() : '';
            return {
                id: crypto.randomUUID(),
                wireId: rawId || null,
                clientMessageId: rawId && CLIENT_MESSAGE_ID_RE.test(rawId) ? rawId : null,
                parts: sanitizeUserParts(wireUserPartsToUiParts(m.content)),
            };
        })
        .filter((m) => m.parts.length);

    const owned = await ownedAttachmentIds(
        candidateMessages.flatMap((m) => collectInternalAttachmentIds(m.parts)),
        session.user.id,
    );
    const userMessages = candidateMessages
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

    // 2. 智能体可用性校验
    const [agent] = await db.select().from(agents).where(eq(agents.id, agentId));
    if (!agent || !agent.enabled) {
        throw createApiError({ statusCode: 404, statusMessage: '智能体不存在或未启用' });
    }

    // 3. 会话归属/智能体匹配 & 模型配置预检（放在扣额之前，避免无权限或未配 Key 时误扣配额及残留空会话）
    const existingConv = conversationId ? (await db.select().from(conversations).where(eq(conversations.id, conversationId)))[0] : undefined;
    if (conversationId && !existingConv) {
        throw createApiError({ statusCode: 404, statusMessage: '会话不存在' });
    }
    if (existingConv) {
        if (existingConv.userId !== session.user.id) {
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
                .select({ id: messagesTable.id })
                .from(messagesTable)
                .where(and(eq(messagesTable.conversationId, existingConv.id), inArray(messagesTable.id, wireIds)));
            for (const r of existingRows) existingMessageIds.add(r.id);
        }
    }
    const { adapter } = await resolveModel(agent.providerId, agent.model);

    // 4. 原子消耗当日对话配额（超限直接抛出 402）
    await consumeChatQuota(session.user.id);

    // 5. 并发加载智能体能力配置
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
    const boundKbIds = kbRows.map((r) => r.kbId);
    const boundMcpIds = mcpRows.map((r) => r.mcpServerId);

    // 6. 会话创建或标题补全
    let row = existingConv;
    const lastUserText = partsToText(userMessages[userMessages.length - 1]?.parts);
    if (!row) {
        const newId = crypto.randomUUID();
        await db.insert(conversations).values({
            id: newId,
            userId: session.user.id,
            agentId,
            title: lastUserText.slice(0, 30) || '新对话',
        });
        row = (await db.select().from(conversations).where(eq(conversations.id, newId)))[0];
    } else if ((row.title === '新对话' || !row.title) && lastUserText.trim()) {
        const autoTitle = lastUserText.trim().slice(0, 30);
        await db.update(conversations).set({ title: autoTitle, updatedAt: new Date() }).where(eq(conversations.id, row.id));
        row.title = autoTitle;
    }
    const conversation = row!;

    // 7. 落库用户消息（按 clientMessageId 幂等；已存在于库中的历史消息不重复插入）并推进会话活跃时间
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

    // 8. 构建上下文窗口并压缩早期工具结果
    const windowed = (
        await db
            .select({ id: messagesTable.id, role: messagesTable.role, parts: messagesTable.parts })
            .from(messagesTable)
            .where(eq(messagesTable.conversationId, conversation.id))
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
            if (part.type === 'tool-call' && typeof part.output === 'string' && part.output.length > MAX_HISTORICAL_TOOL_OUTPUT) {
                return { ...part, output: part.output.slice(0, MAX_HISTORICAL_TOOL_OUTPUT) + '\n...[早期工具结果已压缩]' };
            }
            if (part.type === 'tool-result' && typeof part.content === 'string' && part.content.length > MAX_HISTORICAL_TOOL_OUTPUT) {
                return { ...part, content: part.content.slice(0, MAX_HISTORICAL_TOOL_OUTPUT) + '\n...[早期工具结果已压缩]' };
            }
            return part;
        });
        return { ...m, parts };
    });
    // 压缩早期工具输出后，再按总字符预算从最早的消息开始整条裁剪（保持窗口从用户消息开始）
    const optimizedWindow = trimWindowToBudget(compressedWindow);

    // 9. RAG 知识库检索
    let knowledgeContext: string | null = null;
    if (boundKbIds.length && lastUserText.trim()) {
        try {
            let searchKeyword = lastUserText.trim();
            const isShortOrAnaphoric = searchKeyword.length < 15 || /(它|他|她|这|那|其|上面|前面|上述|这个|那个)/.test(searchKeyword);
            if (isShortOrAnaphoric && trimmedWindow.length > 1) {
                const prevUserMsg = [...trimmedWindow]
                    .slice(0, -1)
                    .reverse()
                    .find((m) => m.role === 'user');
                const prevText = partsToText(prevUserMsg?.parts).trim();
                if (prevText) {
                    searchKeyword = `${prevText} ${searchKeyword}`;
                }
            }

            const { context, hits } = await retrieveContext(boundKbIds, searchKeyword);
            if (context && hits.length > 0) {
                knowledgeContext = context;
            }
        } catch (error) {
            logger.error('chat.rag_retrieve_failed', { conversationId: conversation.id, ...errorLogFields(error) });
        }
    }

    // 先占一个并发流名额，超限在扣额、落库之前就拒绝（流结束时在 finally 里释放）
    const releaseStreamSlot = acquireChatStreamSlot(session.user.id);
    if (!releaseStreamSlot) {
        throw createApiError({
            statusCode: 429,
            statusMessage: `同时进行的对话过多（最多 ${MAX_CONCURRENT_CHAT_STREAMS} 条），请等待当前回复结束或先停止再发送`,
        });
    }

    // 10. 工具集与 MCP 连接
    let allTools: AnyServerTool[] = buildToolSet(boundTools.map((r) => r.tool));
    // 自配置工具会把模型输出直接写进智能体、技能、工具等全局配置并立即对所有用户生效：
    // 提示词注入可以借它改写任何智能体，所以只对管理员会话开放（agent.selfConfig 是开关，角色是闸门）
    if (agent.selfConfig && session.user.role === 'admin') {
        allTools.push(buildSelfConfigTool(agentId));
    }
    let mcpConnections: Awaited<ReturnType<typeof connectEnabledMcpServers>>;
    try {
        mcpConnections = await connectEnabledMcpServers(boundMcpIds);
    } catch (error) {
        releaseStreamSlot();
        throw error;
    }

    let mcpClosed = false;
    const closeMcpOnce = () => {
        if (mcpClosed) return Promise.resolve();
        mcpClosed = true;
        return closeMcpConnections(mcpConnections);
    };

    const abortController = new AbortController();
    const unlinkRequestAbort = linkRequestAbort(c.req.raw, abortController);

    try {
        if (mcpConnections.length) {
            allTools = mergeMcpTools(allTools, mcpConnections);
        }
        allTools = allTools.map(withToolTimeout);

        const toolSummary = [
            ...boundTools.map((r) => `- ${r.tool.name}（${r.tool.type === 'http' ? 'HTTP 工具' : '内置工具'}）：${r.tool.description}`),
            ...mcpConnections.map((conn) => `- [MCP] ${conn.serverName}`),
        ].join('\n');

        const system = buildSystemPrompt(agent, boundSkills, knowledgeContext, toolSummary.trim() ? toolSummary : null, {
            name: session.user.name,
            role: session.user.role,
        });

        const modelPartsByMessage = await resolveWindowModelParts(optimizedWindow, session.user.id);
        const modelUiMessages: UIMessage[] = optimizedWindow.map((m, idx) => ({
            id: m.id,
            role: m.role === 'assistant' ? 'assistant' : 'user',
            parts: (modelPartsByMessage[idx] ?? []) as UIMessage['parts'],
        }));
        const maxSteps = agent.maxSteps ?? 6;
        const modelOptions: Record<string, unknown> = {};
        if (agent.temperature !== null && agent.temperature !== undefined) modelOptions.temperature = agent.temperature;
        if (agent.maxTokens !== null && agent.maxTokens !== undefined) modelOptions.max_tokens = agent.maxTokens;

        const rawStream = chat({
            adapter,
            messages: modelUiMessages,
            systemPrompts: system ? [system] : undefined,
            tools: allTools,
            agentLoopStrategy: combineStrategies([maxIterations(maxSteps), untilFinishReason(['length'])]),
            threadId: conversation.id,
            modelOptions,
            abortController,
        });

        const guarded = guardChatStream(rawStream, abortController, { conversationId: conversation.id });

        // 边转发边用 StreamProcessor 累积本轮生成的 assistant UIMessage（含工具调用与最终回答，完整 parts 不丢数据），
        // 将 messagesForSend 的原文带于 context 供后续需要时使用并不影响流式协议；流结束/中止/断开时统一落库并释放 MCP 连接。
        const processor = new StreamProcessor();
        const persistedStream = async function* (): AsyncGenerator<StreamChunk> {
            try {
                for await (const chunk of guarded) {
                    processor.processChunk(chunk);
                    yield chunk;
                }
            } finally {
                unlinkRequestAbort();
                try {
                    try {
                        processor.finalizeStream();
                    } catch {
                        // 流已中止时 finalize 只用于补齐内部状态，失败不影响已累积 parts 的落库
                    }
                    const produced = processor.getMessages().filter((m) => m.role === 'assistant' && Array.isArray(m.parts) && m.parts.length > 0);
                    if (produced.length) {
                        await db
                            .insert(messagesTable)
                            .values(
                                produced.map((m) => ({
                                    id: crypto.randomUUID(),
                                    conversationId: conversation.id,
                                    role: 'assistant' as const,
                                    parts: m.parts as unknown[],
                                })),
                            )
                            .onConflictDoNothing();
                        await db.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversation.id));
                        if (abortController.signal.aborted) {
                            logger.info('chat.aborted_partial_saved', { conversationId: conversation.id });
                        }
                    }
                } catch (error) {
                    logger.error('chat.assistant_persist_failed', { conversationId: conversation.id, ...errorLogFields(error) });
                } finally {
                    await closeMcpOnce();
                    releaseStreamSlot();
                }
            }
        };

        return toServerSentEventsResponse(persistedStream(), {
            headers: { 'x-conversation-id': conversation.id },
            abortController,
        });
    } catch (error) {
        unlinkRequestAbort();
        await closeMcpOnce();
        releaseStreamSlot();
        throw error;
    }
}
