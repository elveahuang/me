import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { mcpServers } from '../../db/schema';
import { normalizeAdminBoolean } from '../../utils/admin-boolean';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import {
    closeMcpConnections,
    connectMcpServer,
    describeMcpTools,
    maskHeaders,
    mergeHeaders,
    normalizeMcpHeaders,
    normalizeMcpName,
    normalizeMcpTransport,
} from '../../utils/mcp';
import { assertAbsoluteHttpUrl } from '../../utils/outbound';
import { readOptionalJsonBody } from '../../utils/request-body';

export async function handleGetAdminMcpServers(c: ApiContext) {
    await requireAdmin(c);
    const rows = await db.select().from(mcpServers).orderBy(asc(mcpServers.createdAt));
    return c.json(rows.map((row) => ({ ...row, headers: maskHeaders(row.headers) })));
}

export async function handlePostAdminMcpServers(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const name = normalizeMcpName(body.name);
    const url = assertAbsoluteHttpUrl('url', body.url);
    const headers = normalizeMcpHeaders(body.headers);
    const enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
    const id = crypto.randomUUID();

    const row = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${name})::bigint)`);
        const existing = await tx.select({ id: mcpServers.id }).from(mcpServers).where(eq(mcpServers.name, name));
        if (existing.length) {
            throw createApiError({ statusCode: 409, statusMessage: `同名 MCP Server「${name}」已存在` });
        }
        const [inserted] = await tx
            .insert(mcpServers)
            .values({
                id,
                name,
                url,
                transport: normalizeMcpTransport(body.transport),
                headers,
                enabled,
            })
            .returning();
        return inserted;
    });
    return c.json(row ? { ...row, headers: maskHeaders(row.headers) } : row);
}

export async function handlePatchAdminMcpServersId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const body = await readOptionalJsonBody(c);

    const [existing] = await db.select().from(mcpServers).where(eq(mcpServers.id, id));
    if (!existing) throw createApiError({ statusCode: 404, statusMessage: 'MCP Server 不存在' });

    const patch: Partial<typeof mcpServers.$inferInsert> = { updatedAt: new Date() };
    const renamed = body.name !== undefined;
    const newName = renamed ? normalizeMcpName(body.name) : '';
    if (renamed) patch.name = newName;
    if (body.transport !== undefined) patch.transport = normalizeMcpTransport(body.transport);
    if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', existing.enabled);
    if (body.url !== undefined) patch.url = assertAbsoluteHttpUrl('url', body.url);
    if (body.headers !== undefined) patch.headers = mergeHeaders(existing.headers, normalizeMcpHeaders(body.headers));

    let row: typeof mcpServers.$inferSelect | undefined;
    if (renamed) {
        row = await db.transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${newName})::bigint)`);
            const conflict = await tx
                .select({ id: mcpServers.id })
                .from(mcpServers)
                .where(and(eq(mcpServers.name, newName), ne(mcpServers.id, id)));
            if (conflict.length) {
                throw createApiError({ statusCode: 409, statusMessage: `同名 MCP Server「${newName}」已存在` });
            }
            const [updated] = await tx.update(mcpServers).set(patch).where(eq(mcpServers.id, id)).returning();
            return updated;
        });
    } else {
        [row] = await db.update(mcpServers).set(patch).where(eq(mcpServers.id, id)).returning();
    }

    return c.json(row ? { ...row, headers: maskHeaders(row.headers) } : row);
}

export async function handleDeleteAdminMcpServersId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const deleted = await db.delete(mcpServers).where(eq(mcpServers.id, id)).returning({ id: mcpServers.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: 'MCP Server 不存在' });
    return c.json({ ok: true });
}

export async function handleGetAdminMcpServersIdTools(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const [server] = await db.select().from(mcpServers).where(eq(mcpServers.id, id));
    if (!server) throw createApiError({ statusCode: 404, statusMessage: 'MCP Server 不存在' });

    let connection;
    try {
        connection = await connectMcpServer(server);
    } catch (error) {
        return c.json({ ok: false, message: `连接失败：${error instanceof Error ? error.message : String(error)}`, tools: [] });
    }

    try {
        // connectMcpServer 已完成握手与 tools/list 发现，直接复用连接上已发现的工具（含元数据）
        return c.json({
            ok: true,
            serverInfo: { name: server.name },
            tools: describeMcpTools(server.name, connection.tools),
        });
    } finally {
        await closeMcpConnections([connection]);
    }
}
