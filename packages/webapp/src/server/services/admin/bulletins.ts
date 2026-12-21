import { asc, desc, eq } from 'drizzle-orm';
import { bulletins } from '../../db/schema';
import { normalizeAdminBoolean } from '../../utils/admin-boolean';
import type { ApiContext } from '../../utils/api-context';
import { assertBulletinField, normalizeLink, normalizeSortOrder, parseDateInput } from '../../utils/content-ops';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { readOptionalJsonBody } from '../../utils/request-body';

const BULLETIN_EDITABLE = ['title', 'content', 'imageUrl', 'linkText', 'position', 'level'] as const;
const BULLETIN_POSITIONS = ['home', 'chat', 'global'];
const BULLETIN_LEVELS = ['info', 'success', 'warning', 'danger'];

export async function handleGetAdminBulletins(c: ApiContext) {
    await requireAdmin(c);
    const rows = await db.select().from(bulletins).orderBy(asc(bulletins.sortOrder), desc(bulletins.createdAt));
    return c.json({ bulletins: rows });
}

export async function handlePostAdminBulletins(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const title = String(body.title ?? '').trim();
    if (!title) throw createApiError({ statusCode: 400, statusMessage: '标题必填' });

    const patch: Partial<typeof bulletins.$inferInsert> = { title: assertBulletinField('title', title) };
    for (const key of BULLETIN_EDITABLE) {
        if (key === 'title') continue;
        if (body[key] !== undefined) patch[key] = assertBulletinField(key, String(body[key] ?? ''));
    }
    patch.linkUrl = normalizeLink(body.linkUrl);
    if (!BULLETIN_POSITIONS.includes(String(patch.position))) patch.position = 'home';
    if (!BULLETIN_LEVELS.includes(String(patch.level))) patch.level = 'info';
    const startsAt = parseDateInput(body.startsAt);
    const endsAt = parseDateInput(body.endsAt);
    if (startsAt && endsAt && startsAt > endsAt) {
        throw createApiError({ statusCode: 400, statusMessage: '结束时间不能早于开始时间' });
    }

    const id = crypto.randomUUID();
    const [row] = await db
        .insert(bulletins)
        .values({
            id,
            title,
            content: patch.content ?? '',
            imageUrl: patch.imageUrl ?? '',
            linkUrl: patch.linkUrl ?? '',
            linkText: patch.linkText ?? '',
            position: patch.position ?? 'home',
            level: patch.level ?? 'info',
            enabled: normalizeAdminBoolean(body.enabled, 'enabled', true),
            sortOrder: normalizeSortOrder(body.sortOrder),
            startsAt,
            endsAt,
        })
        .returning();
    return c.json(row);
}

export async function handlePatchAdminBulletinsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const [existing] = await db.select().from(bulletins).where(eq(bulletins.id, id));
    if (!existing) throw createApiError({ statusCode: 404, statusMessage: '宣传栏内容不存在' });

    const body = await readOptionalJsonBody(c);
    const patch: Partial<typeof bulletins.$inferInsert> = { updatedAt: new Date() };
    for (const key of BULLETIN_EDITABLE) {
        if (body[key] !== undefined) {
            const value = String(body[key] ?? '');
            if (key === 'position' && !BULLETIN_POSITIONS.includes(value)) continue;
            if (key === 'level' && !BULLETIN_LEVELS.includes(value)) continue;
            patch[key] = assertBulletinField(key, value);
        }
    }
    if (patch.title !== undefined && !patch.title.trim()) {
        throw createApiError({ statusCode: 400, statusMessage: '标题不能为空' });
    }
    if (body.linkUrl !== undefined) patch.linkUrl = normalizeLink(body.linkUrl);
    if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', existing.enabled);
    if (body.sortOrder !== undefined) patch.sortOrder = normalizeSortOrder(body.sortOrder);
    if (body.startsAt !== undefined) patch.startsAt = parseDateInput(body.startsAt);
    if (body.endsAt !== undefined) patch.endsAt = parseDateInput(body.endsAt);

    const startsAt = body.startsAt === undefined ? existing.startsAt : (patch.startsAt ?? null);
    const endsAt = body.endsAt === undefined ? existing.endsAt : (patch.endsAt ?? null);
    if (startsAt && endsAt && startsAt > endsAt) {
        throw createApiError({ statusCode: 400, statusMessage: '结束时间不能早于开始时间' });
    }

    const [row] = await db.update(bulletins).set(patch).where(eq(bulletins.id, id)).returning();
    return c.json(row);
}

export async function handleDeleteAdminBulletinsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const deleted = await db.delete(bulletins).where(eq(bulletins.id, id)).returning({ id: bulletins.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '宣传栏内容不存在' });
    return c.json({ ok: true });
}
