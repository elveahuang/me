import { createDeepSeek } from '@ai-sdk/deepseek';
import { convertToModelMessages, createUIMessageStream, createUIMessageStreamResponse, stepCountIs, streamText, type UIMessage } from 'ai';
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
    agentKnowledgeBases,
    agentMcpServers,
    agentSkills,
    agentTools,
    agents,
    attachments as attachmentsTable,
    conversations,
    messages as messagesTable,
    skills,
    tools as toolsTable,
} from '../db/schema';
import type { ApiRouteMap } from '../utils/api-context';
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
const TOOL_TIMEOUT_MS = 30_000;
const FIRST_CHUNK_TIMEOUT_MS = 60_000;
const CHUNK_TIMEOUT_MS = 60_000;
const USER_PART_TYPES = new Set(['text', 'file', 'image', 'data']);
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

const PROMPT_MAX_CHARS = 8_000;
const MAX_OUTPUT_TOKENS = 2_048;

function internalAttachmentId(url: string): string | null {
    const match = url.match(/^\/api\/attachments\/([0-9a-f-]{36})\/raw$/i);
    return match ? match[1]! : null;
}

function sanitizeUserParts(parts: unknown): unknown[] {
    if (!Array.isArray(parts)) return [];
    return parts.filter((part) => {
        if (!part || typeof part !== 'object') return false;
        const candidate = part as { type?: unknown; text?: unknown; url?: unknown; mediaType?: unknown };
        if (typeof candidate.type !== 'string' || !USER_PART_TYPES.has(candidate.type)) return false;

        if (candidate.type === 'text') {
            return typeof candidate.text === 'string';
        }
        if (candidate.type === 'file' || candidate.type === 'image') {
            if (typeof candidate.url !== 'string' || !candidate.url) return false;
            if (typeof candidate.mediaType !== 'string' || !candidate.mediaType) return false;
            if (candidate.url.startsWith('/')) {
                return INTERNAL_ATTACHMENT_PATH.test(candidate.url);
            }
            try {
                const parsed = new URL(candidate.url);
                return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'data:';
            } catch {
                return false;
            }
        }
        return true;
    });
}

function collectInternalAttachmentIds(parts: unknown[]): string[] {
    const ids: string[] = [];
    for (const p of parts) {
        const url = (p as { url?: unknown })?.url;
        if (typeof url === 'string' && url.startsWith('/')) {
            const id = internalAttachmentId(url);
            if (id) ids.push(id);
        }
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
    return parts.filter((p) => {
        const url = (p as { url?: unknown })?.url;
        if (typeof url !== 'string' || !url.startsWith('/')) return true;
        const id = internalAttachmentId(url);
        return id ? owned.has(id) : false;
    });
}

function normalizeIncomingMessages(value: unknown): UIMessage[] {
    if (!Array.isArray(value)) return [];
    return value.filter((m): m is UIMessage => {
        if (!m || typeof m !== 'object') return false;
        const candidate = m as { role?: unknown; parts?: unknown };
        return typeof candidate.role === 'string' && Array.isArray(candidate.parts);
    });
}

function partsToText(parts: unknown): string {
    if (!Array.isArray(parts)) return '';
    return parts
        .filter(
            (p): p is { type: 'text'; text: string } => !!p && (p as { type?: unknown }).type === 'text' && typeof (p as { text?: unknown }).text === 'string',
        )
        .map((p) => p.text)
        .join('');
}

function deepseekApiKey(): string {
    const raw = (process.env.NUXT_DEEPSEEK_API_KEY || process.env.DEEPSEEK_API_KEY || '').trim();
    return raw && !raw.includes('xxxx') ? raw : '';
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

    const placeholderOf = (p: { filename?: string; mediaType?: string }) => ({
        type: 'text' as const,
        text: `[用户附带了文件：${p.filename || '未命名'}（${p.mediaType || '未知类型'}）]`,
    });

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
                    type: 'file' as const,
                    mediaType: mimeType,
                    filename: row.filename,
                    url: `data:${mimeType};base64,${read.buffer.toString('base64')}`,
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
                            const docPart = { type: 'text' as const, text: `[附件 ${row.filename} 内容]\n${textBody}` };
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
        const p = part as { type?: string; url?: string; filename?: string; mediaType?: string };
        if ((p?.type !== 'file' && p?.type !== 'image') || typeof p.url !== 'string' || !p.url.startsWith('/api/')) {
            return part;
        }
        const attachId = internalAttachmentId(p.url);
        if (!attachId) return placeholderOf(p);
        // 历史消息附件一律转文本占位：不读取并发中的 resolvedCache（否则同一附件是否内联取决于解析完成时序）
        if (!isLatestUserMessage) return placeholderOf(p);
        const resolved = await resolveAttachment(attachId);
        if (resolved) return resolved;
        return placeholderOf(p);
    };

    return Promise.all(
        windowMessages.map((msg, index) => {
            const rawParts = Array.isArray(msg.parts) ? msg.parts : [];
            const isLatestUserMessage = index === lastUserIndex;
            return Promise.all(rawParts.map((part) => resolveSinglePart(part, isLatestUserMessage)));
        }),
    );
}

export const chatRoutes: ApiRouteMap = {
    'POST /api/chat': async (c) => {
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

        const body = await readCappedJsonBody<{ messages: unknown; conversationId?: unknown; agentId?: unknown }>(c, MAX_CHAT_BODY_BYTES);
        const incoming = normalizeIncomingMessages(body?.messages);
        const agentId = typeof body?.agentId === 'string' ? body.agentId : '';
        const conversationId = typeof body?.conversationId === 'string' ? body.conversationId : '';

        if (!agentId) {
            throw createApiError({ statusCode: 400, statusMessage: 'agentId 与 messages 必填' });
        }
        if (conversationId && !UUID_RE.test(conversationId)) {
            throw createApiError({ statusCode: 400, statusMessage: 'conversationId 非法' });
        }

        // 输入边界：仅采信客户端最近至多 MAX_MESSAGES_PER_REQUEST 条用户消息；
        // 消息主键一律由服务端生成，客户端 id 仅作为会话内幂等键（合法格式才保留）。
        const candidateMessages = incoming
            .filter((m) => m.role === 'user')
            .slice(-MAX_MESSAGES_PER_REQUEST)
            .map((m) => {
                const rawId = typeof m.id === 'string' ? m.id.trim() : '';
                return {
                    id: crypto.randomUUID(),
                    clientMessageId: rawId && CLIENT_MESSAGE_ID_RE.test(rawId) ? rawId : null,
                    parts: sanitizeUserParts(m.parts),
                };
            })
            .filter((m) => m.parts.length);

        const owned = await ownedAttachmentIds(
            candidateMessages.flatMap((m) => collectInternalAttachmentIds(m.parts)),
            session.user.id,
        );
        const userMessages = candidateMessages
            .map((m) => ({ id: m.id, clientMessageId: m.clientMessageId, parts: dropUnownedAttachmentRefs(m.parts, owned) }))
            .filter((m) => m.parts.length);

        if (!userMessages.length) {
            throw createApiError({ statusCode: 400, statusMessage: '没有可落库的用户消息内容' });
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
        const { model } = await resolveModel(agent.providerId, agent.model);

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

        // 7. 落库用户消息（按 clientMessageId 幂等）并推进会话活跃时间
        const rowsToInsert = userMessages.map((m) => ({
            id: m.id,
            conversationId: conversation.id,
            role: 'user' as const,
            parts: m.parts,
            clientMessageId: m.clientMessageId,
        }));
        await db.transaction(async (tx) => {
            await tx.insert(messagesTable).values(rowsToInsert).onConflictDoNothing();
            await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversation.id));
        });

        // 8. 构建上下文窗口并压缩早期工具结果
        const windowed = (
            await db
                .select({ role: messagesTable.role, parts: messagesTable.parts })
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
        const optimizedWindow = trimmedWindow.map((m, idx) => {
            if (idx >= historyLength - 2) return m;
            const parts = (m.parts as unknown[] | undefined)?.map((part) => {
                if (part && typeof part === 'object' && 'type' in part && typeof part.type === 'string' && part.type.startsWith('tool-')) {
                    const toolPart = part as { output?: unknown };
                    if (typeof toolPart.output === 'string' && toolPart.output.length > MAX_HISTORICAL_TOOL_OUTPUT) {
                        return {
                            ...part,
                            output: toolPart.output.slice(0, MAX_HISTORICAL_TOOL_OUTPUT) + '\n...[早期工具结果已压缩]',
                        };
                    }
                }
                return part;
            });
            return { ...m, parts };
        });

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

        // 10. 工具集与 MCP 连接
        let toolSet = buildToolSet(boundTools.map((r) => r.tool));
        if (agent.selfConfig) {
            toolSet['self-config'] = buildSelfConfigTool(agentId);
        }
        const mcpConnections = await connectEnabledMcpServers(boundMcpIds);

        let mcpClosed = false;
        const closeMcpOnce = () => {
            if (mcpClosed) return Promise.resolve();
            mcpClosed = true;
            return closeMcpConnections(mcpConnections);
        };

        try {
            if (mcpConnections.length) {
                toolSet = mergeMcpTools(toolSet, mcpConnections);
            }

            const toolSummary = [
                ...boundTools.map((r) => `- ${r.tool.name}（${r.tool.type === 'http' ? 'HTTP 工具' : '内置工具'}）：${r.tool.description}`),
                ...mcpConnections.map((conn) => `- [MCP] ${conn.serverName}`),
            ].join('\n');

            const system = buildSystemPrompt(agent, boundSkills, knowledgeContext, toolSummary.trim() ? toolSummary : null, {
                name: session.user.name,
                role: session.user.role,
            });

            const modelPartsByMessage = await resolveWindowModelParts(optimizedWindow, session.user.id);
            const modelMessages = await convertToModelMessages(
                optimizedWindow.map((m, idx) => ({
                    id: '',
                    role: m.role as UIMessage['role'],
                    parts: (modelPartsByMessage[idx] ?? []) as UIMessage['parts'],
                })),
                { ignoreIncompleteToolCalls: true },
            );
            const maxSteps = agent.maxSteps ?? 6;

            const result = streamText({
                model,
                system: system || undefined,
                messages: modelMessages,
                tools: toolSet,
                temperature: agent.temperature ?? undefined,
                maxOutputTokens: agent.maxTokens ?? undefined,
                stopWhen: stepCountIs(maxSteps),
                timeout: { toolMs: TOOL_TIMEOUT_MS, firstChunkMs: FIRST_CHUNK_TIMEOUT_MS, chunkMs: CHUNK_TIMEOUT_MS },
                abortSignal: c.req.raw.signal,
            });

            const responseStream = createUIMessageStream({
                execute: ({ writer }) => {
                    writer.merge(result.toUIMessageStream({ sendStart: false, sendReasoning: true }));
                },
                onError: (error) => {
                    void closeMcpOnce();
                    logger.error('chat.generate_failed', { conversationId: conversation.id, ...errorLogFields(error) });
                    return '生成回复时出错，请稍后重试';
                },
                onFinish: async ({ messages: responseMessages, isAborted }) => {
                    try {
                        const assistantMessage = [...responseMessages].reverse().find((m) => m.role === 'assistant' && m.parts?.length);
                        if (assistantMessage) {
                            await db
                                .insert(messagesTable)
                                .values({
                                    id: assistantMessage.id || crypto.randomUUID(),
                                    conversationId: conversation.id,
                                    role: 'assistant',
                                    parts: assistantMessage.parts,
                                })
                                .onConflictDoNothing();
                            if (isAborted) {
                                logger.info('chat.aborted_partial_saved', { conversationId: conversation.id });
                            }
                        }
                    } catch (error) {
                        logger.error('chat.assistant_persist_failed', { conversationId: conversation.id, ...errorLogFields(error) });
                    } finally {
                        await closeMcpOnce();
                    }
                },
            });

            return createUIMessageStreamResponse({
                stream: responseStream,
                headers: { 'x-conversation-id': conversation.id },
            });
        } catch (error) {
            await closeMcpOnce();
            throw error;
        }
    },
    'POST /api/completion': async (c) => {
        const session = await requireUser(c);
        const limited = await rateLimit(`completion:${session.user.id}`, 20, 60_000);
        if (!limited.ok) {
            throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
        }

        const body = await readCappedJsonBody<{ prompt?: unknown }>(c);
        const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : '';
        if (!prompt) {
            throw createApiError({ statusCode: 400, statusMessage: 'prompt 必填' });
        }

        const key = deepseekApiKey();
        if (!key) {
            throw createApiError({ statusCode: 400, statusMessage: '未配置 DeepSeek API Key' });
        }

        await consumeChatQuota(session.user.id);
        const deepSeek = createDeepSeek({ apiKey: key });
        const result = streamText({
            model: deepSeek('deepseek-chat'),
            prompt: prompt.slice(0, PROMPT_MAX_CHARS),
            maxOutputTokens: MAX_OUTPUT_TOKENS,
            timeout: { firstChunkMs: FIRST_CHUNK_TIMEOUT_MS, chunkMs: CHUNK_TIMEOUT_MS },
        });
        return result.toUIMessageStreamResponse();
    },
};
