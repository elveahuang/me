import { desc, eq } from 'drizzle-orm';
import { tools } from '../../db/schema';
import { normalizeAdminBoolean } from '../../utils/admin-boolean';
import { normalizeToolConfig, normalizeToolDescription, normalizeToolName, normalizeToolType } from '../../utils/admin-tool-input';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { maskHeaders } from '../../utils/mcp';
import { readOptionalJsonBody } from '../../utils/request-body';

/** 脱敏 HTTP 工具配置中的 headers（与 MCP Server 同一脱敏口径，避免列表接口明文回显 Authorization / API Key） */
export function maskToolConfig(config: Record<string, unknown> | null | undefined): Record<string, unknown> {
    if (!config || typeof config !== 'object' || Array.isArray(config)) return {};
    const rawHeaders = config.headers;
    if (!rawHeaders || typeof rawHeaders !== 'object' || Array.isArray(rawHeaders)) return config;
    return { ...config, headers: maskHeaders(rawHeaders as Record<string, string>) };
}

/**
 * 合并编辑回传的 HTTP 工具 config.headers：
 * - 值为 `****` 且旧配置存在同名 header 时保留真实旧值（防止“编辑→保存”把密钥写成掩码）；
 * - 值为空串或前端 JSON 中已删除的键予以移除，确保管理员可以删掉旧 header。
 */
export function mergeToolConfigHeaders(
    existingConfig: Record<string, unknown> | null | undefined,
    incomingConfig: Record<string, unknown>,
): Record<string, unknown> {
    if (incomingConfig.headers === undefined) return incomingConfig;
    const incomingHeaders = incomingConfig.headers as Record<string, string>;
    const existingHeaders =
        existingConfig?.headers && typeof existingConfig.headers === 'object' && !Array.isArray(existingConfig.headers)
            ? (existingConfig.headers as Record<string, string>)
            : {};
    const merged: Record<string, string> = {};
    for (const [key, value] of Object.entries(incomingHeaders)) {
        if (value === '') continue;
        if (value === '****' && existingHeaders[key] !== undefined) {
            merged[key] = existingHeaders[key]!;
            continue;
        }
        merged[key] = value;
    }
    return { ...incomingConfig, headers: merged };
}

export async function handleGetAdminTools(c: ApiContext) {
    await requireAdmin(c);
    const rows = await db.select().from(tools).orderBy(desc(tools.createdAt));
    return c.json(rows.map((row) => ({ ...row, config: maskToolConfig(row.config) })));
}

export async function handlePostAdminTools(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const name = normalizeToolName(body.name);
    const config = normalizeToolConfig(body.config);
    const type = body.type === undefined ? 'builtin_time' : normalizeToolType(body.type);
    if (type === 'http' && !config.url) {
        throw createApiError({ statusCode: 400, statusMessage: 'HTTP 工具必须配置 config.url' });
    }
    const id = crypto.randomUUID();
    const [row] = await db
        .insert(tools)
        .values({
            id,
            name,
            description: normalizeToolDescription(body.description),
            type,
            config,
            enabled: normalizeAdminBoolean(body.enabled, 'enabled', true),
        })
        .returning();
    return c.json(row ? { ...row, config: maskToolConfig(row.config) } : row);
}

export async function handlePatchAdminToolsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const body = await readOptionalJsonBody(c);
    const [existing] = await db.select().from(tools).where(eq(tools.id, id));
    if (!existing) throw createApiError({ statusCode: 404, statusMessage: '工具不存在' });

    const patch: Partial<typeof tools.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = normalizeToolName(body.name);
    if (body.description !== undefined) patch.description = normalizeToolDescription(body.description);
    if (body.type !== undefined) patch.type = normalizeToolType(body.type);
    if (body.config !== undefined) patch.config = mergeToolConfigHeaders(existing.config, normalizeToolConfig(body.config));
    if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
    const [row] = await db.update(tools).set(patch).where(eq(tools.id, id)).returning();
    if (!row) throw createApiError({ statusCode: 404, statusMessage: '工具不存在' });
    return c.json({ ...row, config: maskToolConfig(row.config) });
}

export async function handleDeleteAdminToolsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const deleted = await db.delete(tools).where(eq(tools.id, id)).returning({ id: tools.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '工具不存在' });
    return c.json({ ok: true });
}
