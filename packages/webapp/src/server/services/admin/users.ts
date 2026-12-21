import { and, count, desc, eq, ilike, or, sql, type SQL } from 'drizzle-orm';
import { orders, user } from '../../db/schema';
import { assertUserId, normalizeBanReason, performUserAction, removeAuthUser } from '../../utils/admin-user-action';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { intParam, likePattern } from '../../utils/query';
import { readOptionalJsonBody } from '../../utils/request-body';
import { deleteUserStorageObjects } from '../../utils/storage';

const USER_ROLES = new Set(['admin', 'editor', 'user']);
const ROLES = ['admin', 'editor', 'user'];
const ACTIONS = ['set-role', 'ban', 'unban'] as const;

export async function handleGetAdminUsers(c: ApiContext) {
    await requireAdmin(c);
    const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);
    const page = intParam(c.req.query('page'), 1, 1, 1e6);
    const offset = (page - 1) * pageSize;

    const keyword = (c.req.query('keyword') ?? '').trim();
    const rawRole = c.req.query('role') ?? '';
    const role = USER_ROLES.has(rawRole) ? rawRole : '';

    const conditions: SQL[] = [];
    if (keyword) {
        const pattern = likePattern(keyword);
        const matched = or(ilike(user.name, pattern), ilike(user.email, pattern));
        if (matched) conditions.push(matched);
    }
    if (role) conditions.push(eq(user.role, role));
    const where = conditions.length ? and(...conditions) : undefined;

    const [list, [filtered], [totals]] = await Promise.all([
        db
            .select({
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role,
                banned: user.banned,
                createdAt: user.createdAt,
            })
            .from(user)
            .where(where)
            .orderBy(desc(user.createdAt))
            .limit(pageSize)
            .offset(offset),
        db.select({ total: count() }).from(user).where(where),
        db
            .select({
                total: count(),
                adminCount: sql<number>`count(*) filter (where ${user.role} = 'admin')::int`,
                bannedCount: sql<number>`count(*) filter (where ${user.banned} is true)::int`,
            })
            .from(user),
    ]);

    const total = Number(filtered?.total ?? 0);
    return c.json({
        users: list,
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        stats: {
            total: Number(totals?.total ?? 0),
            adminCount: Number(totals?.adminCount ?? 0),
            bannedCount: Number(totals?.bannedCount ?? 0),
        },
    });
}

export async function handlePostAdminUsersAction(c: ApiContext) {
    const session = await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const action = body.action as (typeof ACTIONS)[number];
    if (!body.userId || !ACTIONS.includes(action)) {
        throw createApiError({ statusCode: 400, statusMessage: 'userId 与 action 必填' });
    }
    const userId = assertUserId(body.userId);
    if (userId === session.user.id && action !== 'unban') {
        throw createApiError({ statusCode: 400, statusMessage: '不能对自己执行该操作，请让其他管理员处理' });
    }
    if (action === 'set-role' && (!body.role || !ROLES.includes(String(body.role)))) {
        throw createApiError({ statusCode: 400, statusMessage: 'role 不合法' });
    }

    await performUserAction(c.req.raw.headers, userId, action, {
        role: typeof body.role === 'string' ? body.role : undefined,
        banReason: normalizeBanReason(body.banReason),
    });
    return c.json({ ok: true });
}

export async function handleDeleteAdminUsersId(c: ApiContext) {
    await requireAdmin(c);
    const userId = assertUserId(c.req.param('id'));

    // 任意状态的订单都拦：paid/refunded 是营收与退款凭证，pending/closed 也记录着这位用户用过哪个套餐与价格。
    // 级联删除会把这些连同会员记录一并清掉且不可恢复，需要停用账号请改用封禁。
    const [orderStats] = await db
        .select({
            total: count(),
            paid: sql<number>`count(*) filter (where ${orders.status} = 'paid')::int`,
            refunded: sql<number>`count(*) filter (where ${orders.status} = 'refunded')::int`,
        })
        .from(orders)
        .where(eq(orders.userId, userId));
    const orderCount = Number(orderStats?.total ?? 0);
    if (orderCount > 0) {
        const paidCount = Number(orderStats?.paid ?? 0) + Number(orderStats?.refunded ?? 0);
        throw createApiError({
            statusCode: 409,
            statusMessage: paidCount
                ? `该用户有 ${paidCount} 笔已支付/已退款订单，删除会连带清除营收与会员记录，请改用封禁`
                : `该用户有 ${orderCount} 笔订单记录，删除会连带清除订单与会员记录，请改用封禁`,
        });
    }

    // 级联删除只带走附件元数据；对象要在这里显式清理，否则永远留在桶里且无从访问
    await deleteUserStorageObjects(userId);
    await removeAuthUser(c.req.raw.headers, userId);
    return c.json({ ok: true });
}

export async function handleGetAdminTargetUsers(c: ApiContext) {
    await requireAdmin(c);
    const keyword = (c.req.query('keyword') ?? '').trim();
    const limit = intParam(c.req.query('limit'), 30, 1, 100);
    const where = keyword ? sql`${user.name} ilike ${likePattern(keyword)} or ${user.email} ilike ${likePattern(keyword)}` : undefined;

    const [rows, [totalRow]] = await Promise.all([
        db.select({ id: user.id, name: user.name, email: user.email, role: user.role }).from(user).where(where).orderBy(desc(user.createdAt)).limit(limit),
        db
            .select({ count: sql<number>`count(*)::int` })
            .from(user)
            .where(where),
    ]);
    return c.json({ users: rows, total: totalRow?.count ?? 0 });
}
