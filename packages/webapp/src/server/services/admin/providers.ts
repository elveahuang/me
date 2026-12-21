import { and, asc, eq, ne } from 'drizzle-orm';
import { providers } from '../../db/schema';
import { normalizeAdminBoolean } from '../../utils/admin-boolean';
import { normalizeProviderModels } from '../../utils/admin-provider-input';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { assertAbsoluteHttpUrl, readCappedResponseText } from '../../utils/outbound';
import { ensureDefaultProvider } from '../../utils/providers';
import { readOptionalJsonBody } from '../../utils/request-body';

const ERROR_BODY_MAX_BYTES = 2_000;
const MODELS_BODY_MAX_BYTES = 2_000_000;

function maskKey(key: string) {
    if (!key) return '';
    return key.length <= 8 ? '****' : `${key.slice(0, 4)}****${key.slice(-4)}`;
}

export async function handleGetAdminProviders(c: ApiContext) {
    await requireAdmin(c);
    await ensureDefaultProvider();
    const rows = await db.select().from(providers).orderBy(asc(providers.createdAt));
    return c.json(rows.map((p) => ({ ...p, apiKey: maskKey(p.apiKey) })));
}

export async function handlePostAdminProviders(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw createApiError({ statusCode: 400, statusMessage: 'name 必填' });
    if (name.length > 100) throw createApiError({ statusCode: 400, statusMessage: 'name 过长（最多 100 字符）' });
    if (!body.baseUrl) throw createApiError({ statusCode: 400, statusMessage: 'name 和 baseUrl 必填' });

    const isDefault = normalizeAdminBoolean(body.isDefault, 'isDefault', false);
    const enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
    const models = body.models === undefined ? [] : normalizeProviderModels(body.models, 'reject');
    if (body.apiKey !== undefined && typeof body.apiKey !== 'string') {
        throw createApiError({ statusCode: 400, statusMessage: 'apiKey 必须为字符串' });
    }
    const baseUrl = assertAbsoluteHttpUrl('baseUrl', body.baseUrl);
    const id = crypto.randomUUID();

    const row = await db.transaction(async (tx) => {
        if (isDefault) {
            await tx.update(providers).set({ isDefault: false, updatedAt: new Date() }).where(eq(providers.isDefault, true));
        }
        const [inserted] = await tx
            .insert(providers)
            .values({
                id,
                name,
                baseUrl,
                apiKey: typeof body.apiKey === 'string' ? body.apiKey : '',
                models,
                enabled,
                isDefault,
            })
            .returning();
        return inserted!;
    });
    return c.json({ ...row, apiKey: maskKey(row.apiKey) });
}

export async function handlePatchAdminProvidersId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const body = await readOptionalJsonBody(c);

    const patch: Partial<typeof providers.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) {
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name) throw createApiError({ statusCode: 400, statusMessage: 'name 必填' });
        if (name.length > 100) throw createApiError({ statusCode: 400, statusMessage: 'name 过长（最多 100 字符）' });
        patch.name = name;
    }
    if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
    if (body.isDefault !== undefined) patch.isDefault = normalizeAdminBoolean(body.isDefault, 'isDefault', false);
    if (body.baseUrl !== undefined) patch.baseUrl = assertAbsoluteHttpUrl('baseUrl', body.baseUrl);
    if (body.models !== undefined) patch.models = normalizeProviderModels(body.models, 'reject');
    if (typeof body.apiKey === 'string' && body.apiKey && !body.apiKey.includes('****')) {
        patch.apiKey = body.apiKey;
    }

    const becomesDefault = patch.isDefault === true;
    const row = await db.transaction(async (tx) => {
        if (becomesDefault) {
            await tx
                .update(providers)
                .set({ isDefault: false, updatedAt: new Date() })
                .where(and(eq(providers.isDefault, true), ne(providers.id, id)));
        }
        const [updated] = await tx.update(providers).set(patch).where(eq(providers.id, id)).returning();
        if (!updated) throw createApiError({ statusCode: 404, statusMessage: '供应商不存在' });
        return updated;
    });
    return c.json({ ...row, apiKey: maskKey(row.apiKey) });
}

export async function handleDeleteAdminProvidersId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const deleted = await db.delete(providers).where(eq(providers.id, id)).returning({ id: providers.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '供应商不存在' });
    return c.json({ ok: true });
}

export async function handlePostAdminProvidersIdTest(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const [provider] = await db.select().from(providers).where(eq(providers.id, id));
    if (!provider) throw createApiError({ statusCode: 404, statusMessage: '供应商不存在' });

    // 这是管理员在管理后台主动点的连通性自检（与配置保存一样属于管理员可信操作），
    // 允许指向自建内网模型网关；与对话期模型调用 / HTTP 工具的出站 SSRF 闸门（safeOutboundFetch）分属不同信任边界。
    const baseUrl = provider.baseUrl.replace(/\/+$/, '');
    let res: Response;
    try {
        res = await fetch(`${baseUrl}/models`, {
            headers: provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {},
            signal: AbortSignal.timeout(15000),
        });
    } catch (error) {
        return c.json({ ok: false, message: `连接失败：${error instanceof Error ? error.message : String(error)}` });
    }

    if (!res.ok) {
        const { text } = await readCappedResponseText(res, ERROR_BODY_MAX_BYTES).catch(() => ({ text: '' }));
        return c.json({ ok: false, message: `HTTP ${res.status}：${text.slice(0, 300)}` });
    }

    let modelIds: string[] = [];
    try {
        const { text, truncated } = await readCappedResponseText(res, MODELS_BODY_MAX_BYTES);
        if (truncated) throw new Error('models list truncated');
        const json = JSON.parse(text) as { data?: unknown };
        if (!Array.isArray(json.data)) throw new Error('unexpected /models shape');
        modelIds = normalizeProviderModels(
            json.data.map((m) => (m && typeof m === 'object' ? (m as { id?: unknown }).id : m)),
            'skip',
        ).sort();
    } catch {
        return c.json({ ok: true, message: '连接成功，但 /models 响应无法解析出模型列表', models: provider.models });
    }

    if (modelIds.length) {
        await db.update(providers).set({ models: modelIds, updatedAt: new Date() }).where(eq(providers.id, id));
    }
    return c.json({ ok: true, message: `连接成功，发现 ${modelIds.length} 个模型`, models: modelIds });
}
