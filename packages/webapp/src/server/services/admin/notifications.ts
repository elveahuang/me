import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { notificationRecipients, notifications, user } from '../../db/schema';
import type { ApiContext } from '../../utils/api-context';
import { assertContentLen, normalizeLink } from '../../utils/content-ops';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { createNotification } from '../../utils/notify';
import { intParam } from '../../utils/query';
import { readOptionalJsonBody } from '../../utils/request-body';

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

export async function handleGetAdminNotifications(c: ApiContext) {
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
}

export async function handlePostAdminNotifications(c: ApiContext) {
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
}

export async function handleDeleteAdminNotificationsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const deleted = await db.delete(notifications).where(eq(notifications.id, id)).returning({ id: notifications.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '通知不存在' });
    return c.json({ ok: true });
}
