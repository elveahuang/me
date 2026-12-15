import { createDeepSeek } from '@ai-sdk/deepseek';
import { convertToModelMessages, createUIMessageStream, createUIMessageStreamResponse, stepCountIs, streamText, type UIMessage } from 'ai';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { Hono } from 'hono';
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
import { consumeChatQuota } from '../utils/billing';
import { db } from '../utils/db';
import { retrieveContext } from '../utils/embedding';
import { createApiError } from '../utils/errors';
import { requireUser } from '../utils/guard';
import { closeMcpConnections, connectEnabledMcpServers, mergeMcpTools } from '../utils/mcp';
import { resolveModel } from '../utils/providers';
import { rateLimit } from '../utils/rate-limit';
import { readCappedJsonBody } from '../utils/request-body';
import { buildSelfConfigTool } from '../utils/self-config';
import { buildSystemPrompt } from '../utils/system-prompt';
import { buildToolSet } from '../utils/tools';

const MAX_CONTEXT_MESSAGES = 24;
const TOOL_TIMEOUT_MS = 30_000;
const FIRST_CHUNK_TIMEOUT_MS = 60_000;
const CHUNK_TIMEOUT_MS = 60_000;
const USER_PART_TYPES = new Set(['text', 'file', 'image', 'data']);
const INTERNAL_ATTACHMENT_PATH = /^\/api\/attachments\/[0-9a-f-]{36}\/raw$/i;
const MAX_ATTACHMENT_REFS = 500;
const MAX_MESSAGES_PER_REQUEST = 500;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MESSAGE_BYTES = 512 * 1024;
const MAX_CHAT_BODY_BYTES = 2 * MAX_MESSAGE_BYTES;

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

export const chatRouter = new Hono()
    /** 主对话流式生成接口（SSE UIMessageStream） */
    .post('/chat', async (c) => {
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
        if (JSON.stringify(incoming).length > MAX_MESSAGE_BYTES) {
            throw createApiError({ statusCode: 400, statusMessage: '消息体积过大（上限 512KB）' });
        }

        const candidateMessages = incoming
            .filter((m) => m.role === 'user')
            .map((m) => ({
                id: typeof m.id === 'string' && m.id.trim() ? m.id : `cmsg_${crypto.randomUUID()}`,
                parts: sanitizeUserParts(m.parts),
            }))
            .filter((m) => m.parts.length);

        const owned = await ownedAttachmentIds(
            candidateMessages.flatMap((m) => collectInternalAttachmentIds(m.parts)),
            session.user.id,
        );
        const userMessages = candidateMessages
            .map((m) => ({ id: m.id, parts: dropUnownedAttachmentRefs(m.parts, owned) }))
            .filter((m) => m.parts.length)
            .slice(-MAX_MESSAGES_PER_REQUEST);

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

        // 7. 落库用户消息（幂等）并推进会话活跃时间
        const rowsToInsert = userMessages.map((m) => ({ id: m.id, conversationId: conversation.id, role: 'user' as const, parts: m.parts }));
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
                console.error('[chat] RAG 检索异常:', error);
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

            const system = buildSystemPrompt(agent, boundSkills as any, knowledgeContext, toolSummary.trim() ? toolSummary : null, {
                name: session.user.name,
                role: session.user.role,
            });

            const toModelParts = (parts: unknown[]) =>
                parts.map((part) => {
                    const p = part as { type?: string; url?: string; filename?: string; mediaType?: string };
                    if ((p?.type === 'file' || p?.type === 'image') && typeof p.url === 'string' && p.url.startsWith('/api/')) {
                        return {
                            type: 'text' as const,
                            text: `[用户附带了文件：${p.filename || '未命名'}（${p.mediaType || '未知类型'}）]`,
                        };
                    }
                    return part;
                });

            const modelMessages = await convertToModelMessages(
                optimizedWindow.map((m) => ({ id: '', role: m.role as UIMessage['role'], parts: toModelParts(m.parts as unknown[]) as UIMessage['parts'] })),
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
            });

            const responseStream = createUIMessageStream({
                execute: ({ writer }) => {
                    writer.merge(result.toUIMessageStream({ sendStart: false, sendReasoning: true }));
                },
                onError: (error) => {
                    void closeMcpOnce();
                    console.error('[chat] 生成失败:', error);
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
                                console.info(`[chat] 用户中断生成，已保存已产出的部分回复（conversation=${conversation.id}）`);
                            }
                        }
                    } catch (error) {
                        console.error('[chat] 助手消息持久化失败（流已正常结束）:', error);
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
    })
    /** 轻量单轮文本补全 */
    .post('/completion', async (c) => {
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
    });
