import { createMCPClient, type ListToolsResult, type MCPClient } from '@ai-sdk/mcp';
import type { Tool, ToolSet } from 'ai';
import { and, eq, inArray } from 'drizzle-orm';
import { mcpServers } from '../db/schema';
import { db } from './db';
import { createApiError as createError } from './errors';
import { errorLogFields, logger } from './logger';

/**
 * MCP 工具接入：把后台配置的 MCP Server（http/sse）连接起来，
 * 将其工具命名空间化（mcp_<server>_<tool>）后并入智能体的工具集合。
 * 调用方必须在对话结束后调用 closeMcpConnections 释放连接。
 */

type McpRawTool = ListToolsResult['tools'][number];

export interface McpConnection {
    serverId: string;
    serverName: string;
    client: MCPClient;
    tools: ToolSet;
}

/** 建连总预算（握手 + 工具发现），与 HTTP 工具的 15 秒超时同档 */
const MCP_CONNECT_BUDGET_MS = 15_000;

/**
 * 单独一次 `tools/list` 的预算。管理端「查看工具」为了拿原始名称/描述/schema 会在建连之后
 * 再发一次发现请求，同样受这个预算约束。
 */
export const MCP_TOOL_LIST_BUDGET_MS = 15_000;

/**
 * @ai-sdk/mcp 的 `tools()` 内部 `listTools()` 不接收 signal/超时参数：
 * 一台接受 TCP 却迟迟不回包的 MCP 服务器会把请求挂在「已扣额度 → 加载能力绑定」这一步，
 * 最长要等到 undici 的默认上限（约 300 秒）才会自己解开。
 * 这里用统一 deadline 对握手、每页 tools/list 与整体发现做竞速兜底，并显式带 timeout。
 */
async function withinBudget<T>(work: Promise<T>, deadline: AbortSignal, serverName: string): Promise<T> {
    // 竞速落败后底层 promise 仍可能 reject，先接住，免得变成 unhandledRejection 打挂进程
    work.catch(() => undefined);
    const fail = () => new Error(`MCP 建连在 ${MCP_CONNECT_BUDGET_MS}ms 内未完成（${serverName}）`);
    if (deadline.aborted) throw fail();
    let onAbort: () => void;
    const guard = new Promise<never>((_, reject) => {
        onAbort = () => reject(fail());
        deadline.addEventListener('abort', onAbort, { once: true });
    });
    try {
        return await Promise.race([work, guard]);
    } finally {
        deadline.removeEventListener('abort', onAbort!);
    }
}

const MAX_TOOL_PAGES = 100;

/** 分页拉取全部工具原始定义（受 deadline 与单页 timeout 约束） */
async function listAllToolDefinitions(client: MCPClient, deadline: AbortSignal, serverName: string): Promise<McpRawTool[]> {
    const tools: McpRawTool[] = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_TOOL_PAGES; page += 1) {
        const result = await withinBudget(
            client.listTools({ ...(cursor ? { params: { cursor } } : {}), options: { signal: deadline, timeout: MCP_TOOL_LIST_BUDGET_MS } }),
            deadline,
            serverName,
        );
        tools.push(...result.tools);
        if (!result.nextCursor) return tools;
        if (seenCursors.has(result.nextCursor)) throw new Error(`MCP 工具分页游标重复（${serverName}）`);
        seenCursors.add(result.nextCursor);
        cursor = result.nextCursor;
    }
    throw new Error(`MCP 工具分页超过 ${MAX_TOOL_PAGES} 页（${serverName}）`);
}

function attachMcpToolMetadata(tool: Tool, serverName: string, definition: McpRawTool): Tool {
    const existing = (tool as Tool & { metadata?: Record<string, unknown> }).metadata ?? {};
    const title = typeof definition.title === 'string' ? definition.title : definition.annotations?.title;
    return {
        ...(tool as Tool & Record<string, unknown>),
        metadata: {
            ...existing,
            mcp: {
                serverName,
                serverToolName: definition.name,
                ...(typeof title === 'string' && title ? { title } : {}),
                ...(definition.inputSchema ? { inputSchema: definition.inputSchema as unknown as Record<string, unknown> } : {}),
            },
        },
    } as Tool;
}

/** 给 MCP 工具统一加 mcp_<server>_ 前缀并保留原始定义元数据（供管理端展示） */
function namespaceMcpTools(serverName: string, client: MCPClient, definitions: McpRawTool[]): ToolSet {
    const prefix = prefixOf(serverName);
    const rawTools = client.toolsFromDefinitions({ tools: definitions, nextCursor: undefined }) as ToolSet;
    const byName = new Map(definitions.map((def) => [def.name, def]));
    const namespaced: ToolSet = {};
    for (const [toolName, tool] of Object.entries(rawTools)) {
        const definition = byName.get(toolName);
        namespaced[`${prefix}_${toolName}`] = definition ? attachMcpToolMetadata(tool, serverName, definition) : tool;
    }
    return namespaced;
}

export async function connectMcpServer(server: {
    id: string;
    name: string;
    url: string;
    transport: string;
    headers: Record<string, string>;
}): Promise<McpConnection> {
    const deadline = AbortSignal.timeout(MCP_CONNECT_BUDGET_MS);
    const client = await createMCPClient({
        transport:
            server.transport === 'sse' ? { type: 'sse', url: server.url, headers: server.headers } : { type: 'http', url: server.url, headers: server.headers },
        // 兼容标准 initialize 握手的老 MCP 服务器：跳过新版 server/discover 探测，避免不识别该方法的服务端直接拒连
        protocolVersionDiscovery: false,
        initializationOptions: { signal: deadline, timeout: MCP_TOOL_LIST_BUDGET_MS },
        onUncaughtError: (error) => logger.error('mcp.uncaught_error', { server: server.name, ...errorLogFields(error) }),
    });
    // 工具列表变更通知仅做日志记录；MCP 客户端本身不自动刷新快照
    client.onNotification((notification) => {
        if (notification.method === 'notifications/tools/list_changed') {
            logger.info('mcp.tool_list_changed', { server: server.name });
        }
    });
    try {
        const definitions = await withinBudget(listAllToolDefinitions(client, deadline, server.name), deadline, server.name);
        const tools = namespaceMcpTools(server.name, client, definitions);
        return { serverId: server.id, serverName: server.name, client, tools };
    } catch (error) {
        // 客户端已经握手成功，tools/资源发现才失败；不关掉就把这条连接永久漏在进程里，
        // 而上层（connectEnabledMcpServers）只会收到 rejected Promise，拿不到 client 句柄。
        await client.close().catch((closeError) => logger.error('mcp.close_partial_connection_failed', { server: server.name, ...errorLogFields(closeError) }));
        throw error;
    }
}

/** 服务器名转工具名前缀（与旧版 mcp_<name>_ 命名保持一致） */
export function prefixOf(serverName: string): string {
    return `mcp_${serverName.replace(/[^\w]/g, '_')}`;
}

export async function connectEnabledMcpServers(serverIds: string[]) {
    const connections: McpConnection[] = [];
    if (!serverIds.length) return connections;

    // 直接在 SQL 里用 inArray 取「已启用且被本智能体绑定」的服务器，
    // 不要全表拉取启用项后在 JS 里 filter——MCP 服务器数量会随运营增长。
    const rows = await db
        .select()
        .from(mcpServers)
        .where(and(inArray(mcpServers.id, [...new Set(serverIds)]), eq(mcpServers.enabled, true)));
    // 并发建连：每个服务器的失败已被单独捕获，互不影响，串行会把连接延迟线性累加到首 token 前。
    const settled = await Promise.allSettled(rows.map((row) => connectMcpServer(row)));
    for (const [i, row] of rows.entries()) {
        const result = settled[i]!;
        if (result.status === 'fulfilled') connections.push(result.value);
        else logger.error('mcp.connect_failed', { server: row.name, ...errorLogFields(result.reason) });
    }
    return connections;
}

export function mergeMcpTools(base: ToolSet, connections: McpConnection[]): ToolSet {
    // 同名工具只保留先出现的一个（内置/HTTP 工具优先于 MCP）：名称重复会让模型接口拒绝整次请求，
    // 或让后一个静默覆盖前一个。常见于名字只差符号的两个 MCP 服务器（前缀都归一成 mcp_a_b_），
    // 以及 HTTP 工具恰好起名成 mcp_xxx 的情况。
    const seen = new Set<string>();
    const merged: ToolSet = {};
    for (const [name, tool] of [...Object.entries(base), ...connections.flatMap((c) => Object.entries(c.tools))]) {
        if (seen.has(name)) {
            logger.warn('mcp.duplicate_tool_name_dropped', { tool: name });
            continue;
        }
        seen.add(name);
        merged[name] = tool;
    }
    return merged;
}

export async function closeMcpConnections(connections: McpConnection[]) {
    for (const c of connections) {
        try {
            await c.client.close();
        } catch (error) {
            logger.error('mcp.close_connection_failed', { server: c.serverName, ...errorLogFields(error) });
        }
    }
}

/** 管理端「查看工具」的响应工具项（保持既有前端结构） */
export function describeMcpTools(serverName: string, tools: ToolSet | Array<Record<string, unknown>>) {
    const prefix = prefixOf(serverName);
    const entries: Array<[string, Record<string, unknown>]> = Array.isArray(tools)
        ? tools.map((t) => [typeof t.name === 'string' ? t.name : '', t])
        : Object.entries(tools).map(([name, tool]) => [name, tool as unknown as Record<string, unknown>]);
    return entries.map(([keyName, t]) => {
        const metadata = (t.metadata as { mcp?: { serverToolName?: unknown; title?: unknown; inputSchema?: unknown } } | undefined)?.mcp;
        const originalName =
            typeof metadata?.serverToolName === 'string'
                ? metadata.serverToolName
                : typeof t.toolName === 'string'
                  ? t.toolName
                  : typeof t.name === 'string' && t.name
                    ? t.name
                    : '';
        const displayName = typeof t.name === 'string' && t.name ? t.name : keyName || `${prefix}_${originalName}`;
        const title = typeof metadata?.title === 'string' ? metadata.title : '';
        const description = typeof t.description === 'string' && t.description ? t.description : title;
        return {
            name: displayName,
            originalName,
            description,
            inputSchema: metadata?.inputSchema ?? null,
        };
    });
}

/** 敏感 header 的掩码值（MCP 配置里常放 API Key，列表接口不应明文回显） */
const MASKED_HEADER_VALUE = '****';

/**
 * 管理端 mcp-servers 的入参归一（POST 与 PATCH 共用一份）。
 *
 * name 会当作运行时工具前缀（mcp_<name>_<tool>）；headers 落 jsonb 列，数组/字符串都能「合法」写入，
 * 之后被连接层当对象展开就会让每个用到该服务器的会话抛错；enabled 是 boolean 列，非布尔直写会被
 * PostgreSQL 拒成 500 并把 SQL 细节透出响应体。
 */
const MCP_NAME_MAX = 100;

export function normalizeMcpName(raw: unknown): string {
    const name = typeof raw === 'string' ? raw.trim() : '';
    if (!name) throw createError({ statusCode: 400, statusMessage: 'name 必填' });
    if (name.length > MCP_NAME_MAX) throw createError({ statusCode: 400, statusMessage: `name 过长（最多 ${MCP_NAME_MAX} 字符）` });
    return name;
}

export function normalizeMcpTransport(raw: unknown): string {
    return raw === 'sse' ? 'sse' : 'http';
}

export function normalizeMcpHeaders(raw: unknown): Record<string, string> {
    if (raw === undefined || raw === null) return {};
    if (typeof raw !== 'object' || Array.isArray(raw)) throw createError({ statusCode: 400, statusMessage: 'headers 必须为对象' });
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        // 列类型是 Record<string,string>，而连接层会把这些值直接塞进请求头：
        // 数字/对象虽然能进 jsonb，运行时要不出错要么被静默 stringify 成 "[object Object]"
        if (typeof value !== 'string') throw createError({ statusCode: 400, statusMessage: `header「${key}」的值必须为字符串` });
        headers[key] = value;
    }
    return headers;
}

export function maskHeaders(headers: Record<string, string> | null | undefined): Record<string, string> {
    const masked: Record<string, string> = {};
    for (const [key, value] of Object.entries(headers ?? {})) {
        masked[key] = value ? MASKED_HEADER_VALUE : '';
    }
    return masked;
}

/**
 * 合并前端回传的 headers：值为掩码时保留旧值（用户没改），空值表示删除该 header。
 * 这样管理端"编辑 → 保存"不会把真实密钥覆盖成 `****`。
 */
export function mergeHeaders(
    existing: Record<string, string> | null | undefined,
    incoming: Record<string, unknown> | null | undefined,
): Record<string, string> {
    const merged: Record<string, string> = { ...(existing ?? {}) };
    for (const [key, rawValue] of Object.entries(incoming ?? {})) {
        if (typeof rawValue !== 'string') continue;
        if (rawValue === MASKED_HEADER_VALUE) continue;
        if (rawValue === '') {
            delete merged[key];
            continue;
        }
        merged[key] = rawValue;
    }
    return merged;
}
