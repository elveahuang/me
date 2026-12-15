import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { bulletins, news, notificationRecipients, notifications, user } from '../../db/schema';
import { normalizeAdminBoolean } from '../../utils/admin-boolean';
import type { ApiRouteMap } from '../../utils/api-context';
import { assertBulletinField, assertContentLen, normalizeLink, normalizeNewsBody, normalizeSortOrder, parseDateInput } from '../../utils/content-ops';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { createNotification } from '../../utils/notify';
import { intParam, likePattern } from '../../utils/query';
import { readOptionalJsonBody } from '../../utils/request-body';

const BULLETIN_EDITABLE = ['title', 'content', 'imageUrl', 'linkText', 'position', 'level'] as const;
const BULLETIN_POSITIONS = ['home', 'chat', 'global'];
const BULLETIN_LEVELS = ['info', 'success', 'warning', 'danger'];

const NOTIFICATION_TYPES = ['system', 'announcement', 'activity', 'billing'];
const NOTIFICATION_LEVELS = ['info', 'success', 'warning', 'danger'];
const TARGET_USERS_MAX = 500;

async function resolveTargetUserIds(input: unknown): Promise<string[]> {
    const values = [...new Set((Array.isArray(input) ? input : []).map((v) => String(v).trim()).filter(Boolean))];
    if (values.length > TARGET_USERS_MAX) {
        throw createApiError({ statusCode: 400, statusMessage: `定向推送最多 ${TARGET_USERS_MAX} 个用户，其余请使用全员广播` });
    }
    if (!values.length) return [];
    const lower = values.map((v) => v.toLowerCase());
    const rows = await db
        .select({ id: user.id })
        .from(user)
        .where(or(inArray(user.id, values), inArray(sql`lower(${user.email})`, lower), inArray(sql`lower(${user.name})`, lower)));
    return [...new Set(rows.map((row) => row.id))];
}

export const adminContentRoutes: ApiRouteMap = {
    'GET /api/admin/news': async (c) => {
        await requireAdmin(c);
        const rawStatus = c.req.query('status');
        const status = rawStatus && rawStatus !== 'all' ? rawStatus : '';
        const rawCategory = c.req.query('category');
        const category = rawCategory && rawCategory !== 'all' ? rawCategory : '';
        const keyword = (c.req.query('keyword') ?? '').trim();
        const page = intParam(c.req.query('page'), 1, 1, 1e6);
        const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);

        const filters = [];
        if (status) filters.push(eq(news.status, status));
        if (category) filters.push(eq(news.category, category));
        if (keyword) filters.push(sql`(${news.title} ilike ${likePattern(keyword)} or ${news.summary} ilike ${likePattern(keyword)})`);
        const where = filters.length ? and(...filters) : undefined;

        const [items, [totalRow]] = await Promise.all([
            db
                .select({
                    id: news.id,
                    title: news.title,
                    summary: news.summary,
                    coverImage: news.coverImage,
                    category: news.category,
                    tags: news.tags,
                    status: news.status,
                    pinned: news.pinned,
                    viewCount: news.viewCount,
                    publishedAt: news.publishedAt,
                    createdAt: news.createdAt,
                    updatedAt: news.updatedAt,
                })
                .from(news)
                .where(where)
                .orderBy(desc(news.pinned), desc(news.createdAt))
                .limit(pageSize)
                .offset((page - 1) * pageSize),
            db
                .select({ count: sql<number>`count(*)::int` })
                .from(news)
                .where(where),
        ]);

        return c.json({ items, total: totalRow?.count ?? 0, page, pageSize });
    },
    'POST /api/admin/news': async (c) => {
        const session = await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const patch = normalizeNewsBody(body);
        const title = String(patch.title ?? '');
        if (!title) throw createApiError({ statusCode: 400, statusMessage: '标题必填' });

        const id = crypto.randomUUID();
        await db.insert(news).values({
            id,
            title,
            summary: String(patch.summary ?? ''),
            content: String(patch.content ?? ''),
            coverImage: String(patch.coverImage ?? ''),
            category: String(patch.category ?? 'general') || 'general',
            tags: (patch.tags as string[]) ?? [],
            status: String(patch.status ?? 'draft'),
            pinned: patch.pinned === true,
            authorId: session.user.id,
            publishedAt: (patch.publishedAt as Date | null) ?? null,
        });
        const [row] = await db.select().from(news).where(eq(news.id, id));
        return c.json(row);
    },
    'GET /api/admin/news/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const [existing] = await db.select().from(news).where(eq(news.id, id));
        if (!existing) throw createApiError({ statusCode: 404, statusMessage: '资讯不存在' });
        return c.json(existing);
    },
    'PATCH /api/admin/news/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const [existing] = await db.select().from(news).where(eq(news.id, id));
        if (!existing) throw createApiError({ statusCode: 404, statusMessage: '资讯不存在' });

        const body = await readOptionalJsonBody(c);
        const patch: Record<string, unknown> = { updatedAt: new Date(), ...normalizeNewsBody(body, { existing }) };
        await db.update(news).set(patch).where(eq(news.id, id));
        const [row] = await db.select().from(news).where(eq(news.id, id));
        return c.json(row);
    },
    'DELETE /api/admin/news/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const deleted = await db.delete(news).where(eq(news.id, id)).returning({ id: news.id });
        if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '资讯不存在' });
        return c.json({ ok: true });
    },
    'GET /api/admin/bulletins': async (c) => {
        await requireAdmin(c);
        const rows = await db.select().from(bulletins).orderBy(asc(bulletins.sortOrder), desc(bulletins.createdAt));
        return c.json({ bulletins: rows });
    },
    'POST /api/admin/bulletins': async (c) => {
        await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const title = String(body.title ?? '').trim();
        if (!title) throw createApiError({ statusCode: 400, statusMessage: '标题必填' });

        const patch: Record<string, unknown> = { title: assertBulletinField('title', title) };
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
        await db.insert(bulletins).values({
            id,
            title,
            content: String(patch.content ?? ''),
            imageUrl: String(patch.imageUrl ?? ''),
            linkUrl: String(patch.linkUrl ?? ''),
            linkText: String(patch.linkText ?? ''),
            position: String(patch.position),
            level: String(patch.level),
            enabled: normalizeAdminBoolean(body.enabled, 'enabled', true),
            sortOrder: normalizeSortOrder(body.sortOrder),
            startsAt,
            endsAt,
        });
        const [row] = await db.select().from(bulletins).where(eq(bulletins.id, id));
        return c.json(row);
    },
    'PATCH /api/admin/bulletins/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const [existing] = await db.select().from(bulletins).where(eq(bulletins.id, id));
        if (!existing) throw createApiError({ statusCode: 404, statusMessage: '宣传栏内容不存在' });

        const body = await readOptionalJsonBody(c);
        const patch: Record<string, unknown> = { updatedAt: new Date() };
        for (const key of BULLETIN_EDITABLE) {
            if (body[key] !== undefined) {
                const value = String(body[key] ?? '');
                if (key === 'position' && !BULLETIN_POSITIONS.includes(value)) continue;
                if (key === 'level' && !BULLETIN_LEVELS.includes(value)) continue;
                patch[key] = assertBulletinField(key, value);
            }
        }
        if (patch.title !== undefined && !String(patch.title).trim()) {
            throw createApiError({ statusCode: 400, statusMessage: '标题不能为空' });
        }
        if (body.linkUrl !== undefined) patch.linkUrl = normalizeLink(body.linkUrl);
        if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', existing.enabled);
        if (body.sortOrder !== undefined) patch.sortOrder = normalizeSortOrder(body.sortOrder);
        if (body.startsAt !== undefined) patch.startsAt = parseDateInput(body.startsAt);
        if (body.endsAt !== undefined) patch.endsAt = parseDateInput(body.endsAt);

        const startsAt = body.startsAt === undefined ? existing.startsAt : (patch.startsAt as Date | null);
        const endsAt = body.endsAt === undefined ? existing.endsAt : (patch.endsAt as Date | null);
        if (startsAt && endsAt && startsAt > endsAt) {
            throw createApiError({ statusCode: 400, statusMessage: '结束时间不能早于开始时间' });
        }

        await db.update(bulletins).set(patch).where(eq(bulletins.id, id));
        const [row] = await db.select().from(bulletins).where(eq(bulletins.id, id));
        return c.json(row);
    },
    'DELETE /api/admin/bulletins/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const deleted = await db.delete(bulletins).where(eq(bulletins.id, id)).returning({ id: bulletins.id });
        if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '宣传栏内容不存在' });
        return c.json({ ok: true });
    },
    'GET /api/admin/notifications': async (c) => {
        await requireAdmin(c);
        const rawAudience = c.req.query('audience');
        const audience = rawAudience && rawAudience !== 'all' ? rawAudience : '';
        const rawType = c.req.query('type');
        const type = rawType && rawType !== 'all' ? rawType : '';
        const page = intParam(c.req.query('page'), 1, 1, 1e6);
        const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);

        const filters = [];
        if (audience) filters.push(eq(notifications.audience, audience));
        if (type) filters.push(eq(notifications.type, type));
        const where = filters.length ? and(...filters) : undefined;

        const [items, [totalRow]] = await Promise.all([
            db
                .select({
                    id: notifications.id,
                    title: notifications.title,
                    content: notifications.content,
                    type: notifications.type,
                    level: notifications.level,
                    audience: notifications.audience,
                    linkUrl: notifications.linkUrl,
                    createdAt: notifications.createdAt,
                })
                .from(notifications)
                .where(where)
                .orderBy(desc(notifications.createdAt))
                .limit(pageSize)
                .offset((page - 1) * pageSize),
            db
                .select({ count: sql<number>`count(*)::int` })
                .from(notifications)
                .where(where),
        ]);

        const ids = items.map((item) => item.id);
        const stats = ids.length
            ? await db
                  .select({
                      notificationId: notificationRecipients.notificationId,
                      readCount: sql<number>`count(*) filter (where ${notificationRecipients.readAt} is not null)::int`,
                      targetCount: sql<number>`count(*)::int`,
                  })
                  .from(notificationRecipients)
                  .where(inArray(notificationRecipients.notificationId, ids))
                  .groupBy(notificationRecipients.notificationId)
            : [];
        const statsMap = new Map(stats.map((row) => [row.notificationId, row]));

        const hasBroadcast = items.some((item) => item.audience === 'all');
        const [userCountRow] = hasBroadcast ? await db.select({ count: sql<number>`count(*)::int` }).from(user) : [{ count: 0 }];
        const broadcastBase = userCountRow?.count ?? 0;

        return c.json({
            items: items.map((item) => {
                const stat = statsMap.get(item.id);
                const isBroadcast = item.audience === 'all';
                return {
                    ...item,
                    readCount: stat?.readCount ?? 0,
                    targetCount: isBroadcast ? broadcastBase : (stat?.targetCount ?? 0),
                    audienceBase: isBroadcast ? 'all-users' : 'selected',
                };
            }),
            total: totalRow?.count ?? 0,
            page,
            pageSize,
            broadcastBase,
        });
    },
    'POST /api/admin/notifications': async (c) => {
        const session = await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const title = String(body.title ?? '').trim();
        if (!title) throw createApiError({ statusCode: 400, statusMessage: '消息标题必填' });
        assertContentLen(title, 200, '消息标题');

        const audience = body.audience === 'users' ? 'users' : 'all';
        let userIds: string[] = [];
        if (audience === 'users') {
            userIds = await resolveTargetUserIds(body.targetUsers);
            if (!userIds.length) {
                throw createApiError({ statusCode: 400, statusMessage: '定向推送至少需要选择一个有效用户' });
            }
        }

        const id = await createNotification({
            title,
            content: assertContentLen(String(body.content ?? ''), 5000, '消息内容'),
            type: NOTIFICATION_TYPES.includes(String(body.type)) ? String(body.type) : 'system',
            level: NOTIFICATION_LEVELS.includes(String(body.level)) ? String(body.level) : 'info',
            audience,
            linkUrl: normalizeLink(body.linkUrl),
            createdBy: session.user.id,
            userIds,
        });

        const [row] = await db.select().from(notifications).where(eq(notifications.id, id));
        return c.json({ ...row, targetCount: audience === 'users' ? userIds.length : 0, readCount: 0 });
    },
    'DELETE /api/admin/notifications/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const [existing] = await db.select().from(notifications).where(eq(notifications.id, id));
        if (!existing) throw createApiError({ statusCode: 404, statusMessage: '通知不存在' });

        await db.delete(notifications).where(eq(notifications.id, id));
        return c.json({ ok: true });
    },
};
