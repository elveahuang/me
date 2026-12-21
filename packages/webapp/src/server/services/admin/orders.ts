import { and, count, desc, eq, gte, ilike, lte, or, sql, type SQL } from 'drizzle-orm';
import { orders, user } from '../../db/schema';
import type { ApiContext } from '../../utils/api-context';
import { closeStalePendingOrders, requestOrderRefund } from '../../utils/billing';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { intParam, likePattern } from '../../utils/query';
import { readOptionalJsonBody } from '../../utils/request-body';

const ORDER_STATUSES = new Set(['pending', 'paid', 'closed', 'refunded']);

function parseDateBoundary(value: string | undefined, isEnd = false): Date | null {
    const raw = value?.trim();
    if (!raw) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const dayStart = Date.parse(`${raw}T00:00:00+08:00`);
        if (Number.isNaN(dayStart)) return null;
        return new Date(isEnd ? dayStart + 86_400_000 - 1 : dayStart);
    }
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export async function handleGetAdminOrders(c: ApiContext) {
    await requireAdmin(c);
    const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);
    const page = intParam(c.req.query('page'), 1, 1, 1e6);
    const offset = (page - 1) * pageSize;

    const rawStatus = c.req.query('status') ?? '';
    const status = ORDER_STATUSES.has(rawStatus) ? rawStatus : null;
    const keyword = (c.req.query('keyword') ?? '').trim();

    const conditions: SQL[] = [];
    if (status) conditions.push(eq(orders.status, status));
    if (keyword) {
        const pattern = likePattern(keyword);
        const matched = or(ilike(orders.orderNo, pattern), ilike(user.email, pattern), ilike(orders.planCode, pattern));
        if (matched) conditions.push(matched);
    }
    const from = parseDateBoundary(c.req.query('dateFrom'));
    if (from) conditions.push(gte(orders.createdAt, from));
    const to = parseDateBoundary(c.req.query('dateTo'), true);
    if (to) conditions.push(lte(orders.createdAt, to));

    const where = conditions.length ? and(...conditions) : undefined;

    const [list, [totals]] = await Promise.all([
        db
            .select({
                id: orders.id,
                orderNo: orders.orderNo,
                userEmail: user.email,
                planCode: orders.planCode,
                period: orders.period,
                amountCents: orders.amountCents,
                status: orders.status,
                provider: orders.provider,
                providerTradeNo: orders.providerTradeNo,
                paidAt: orders.paidAt,
                refundNo: orders.refundNo,
                refundReason: orders.refundReason,
                refundedAt: orders.refundedAt,
                createdAt: orders.createdAt,
            })
            .from(orders)
            .leftJoin(user, eq(orders.userId, user.id))
            .where(where)
            .orderBy(desc(orders.createdAt))
            .limit(pageSize)
            .offset(offset),
        db
            .select({
                total: count(),
                paidCount: sql<number>`count(*) filter (where ${orders.status} = 'paid')::int`,
                pendingCount: sql<number>`count(*) filter (where ${orders.status} = 'pending')::int`,
                closedCount: sql<number>`count(*) filter (where ${orders.status} = 'closed')::int`,
                refundedCount: sql<number>`count(*) filter (where ${orders.status} = 'refunded')::int`,
                paidAmountCents: sql<number>`coalesce(sum(${orders.amountCents}) filter (where ${orders.status} = 'paid'), 0)::bigint`,
            })
            .from(orders)
            .leftJoin(user, eq(orders.userId, user.id))
            .where(where),
    ]);

    const total = Number(totals?.total ?? 0);
    return c.json({
        orders: list,
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        stats: {
            total,
            paidCount: Number(totals?.paidCount ?? 0),
            pendingCount: Number(totals?.pendingCount ?? 0),
            closedCount: Number(totals?.closedCount ?? 0),
            refundedCount: Number(totals?.refundedCount ?? 0),
            paidAmountCents: Number(totals?.paidAmountCents ?? 0),
        },
    });
}

export async function handlePostAdminOrdersCleanStale(c: ApiContext) {
    await requireAdmin(c);
    const closedCount = await closeStalePendingOrders();
    return c.json({ ok: true, closedCount });
}

export async function handlePostAdminOrdersOrderNoRefund(c: ApiContext) {
    await requireAdmin(c);
    const orderNo = c.req.param('orderNo');
    const body = await readOptionalJsonBody<{ reason?: unknown }>(c);
    if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') {
        throw createApiError({ statusCode: 400, statusMessage: '退款原因必须为字符串' });
    }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : undefined;
    return c.json(await requestOrderRefund(orderNo, reason));
}
