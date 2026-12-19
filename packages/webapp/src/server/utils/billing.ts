import { and, asc, desc, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { membershipPlans, orders, usageCounters, userMemberships } from '../db/schema';
import { db } from './db';
import { createApiError as createError } from './errors';
import { errorLogFields, logger } from './logger';
import { getPaymentProvider, withChannelTimeout } from './payments';
import { cacheDel, cacheGetOrSet, getRedisClient } from './redis';

/**
 * 计费核心：会员解析、订单创建与支付成功后的开通、每日配额。
 * 支付渠道细节见 server/utils/payments（本文件只面向订单表与会员表）。
 */

export type BillingPeriod = 'monthly' | 'yearly';

/** 订单支付超时（2 小时未支付自动关单展示） */
export const ORDER_TTL_MS = 2 * 60 * 60 * 1000;

/** 免费档兜底配额（membership_plans 缺 free 行时使用，防全站无限对话） */
const DEFAULT_DAILY_QUOTA = 20;

/** 会员有效期：按周期顺延；已有未过期会员时从当前到期时间续期。月末日期 clamp 到目标月最后一天 */
function addPeriod(from: Date, period: BillingPeriod): Date {
    const next = new Date(from);
    const day = next.getDate();
    if (period === 'yearly') {
        next.setMonth(next.getMonth() + 12);
    } else {
        next.setMonth(next.getMonth() + 1);
    }
    // setMonth 溢出时会跳到下下月（如 1/31 + 1 月 → 3/3），回退到目标月最后一天
    if (next.getDate() !== day) next.setDate(0);
    return next;
}

/** 用量统计的日 key（UTC+8 归日，与国内用户的使用习惯一致） */
function usagePeriodKey(now = new Date()): string {
    const cst = new Date(now.getTime() + 8 * 60 * 60 * 1000);
    return cst.toISOString().slice(0, 10);
}

export interface Plan {
    id: string;
    code: string;
    name: string;
    description: string;
    chatQuotaPerDay: number | null;
    monthlyPriceCents: number;
    yearlyPriceCents: number | null;
    enabled: boolean;
    sortOrder: number;
}

const PLANS_CACHE_KEY = 'cache:plans:active';

async function queryPlansFromDb(includeDisabled: boolean): Promise<Plan[]> {
    const rows = includeDisabled
        ? await db.select().from(membershipPlans).orderBy(membershipPlans.sortOrder, membershipPlans.id)
        : await db.select().from(membershipPlans).where(eq(membershipPlans.enabled, true)).orderBy(membershipPlans.sortOrder, membershipPlans.id);
    return rows.map((r) => ({
        id: r.id,
        code: r.code,
        name: r.name,
        description: r.description,
        chatQuotaPerDay: r.chatQuotaPerDay,
        monthlyPriceCents: r.monthlyPriceCents,
        yearlyPriceCents: r.yearlyPriceCents,
        enabled: r.enabled,
        sortOrder: r.sortOrder,
    }));
}

export async function listPlans(includeDisabled = false): Promise<Plan[]> {
    if (includeDisabled) {
        return queryPlansFromDb(true);
    }
    // 启用状态的套餐列表缓存 10 分钟，管理端修改时触发失效
    return cacheGetOrSet(PLANS_CACHE_KEY, 600, () => queryPlansFromDb(false));
}

/** 清理前台套餐列表缓存（管理端增删改套餐时调用） */
export async function invalidatePlansCache(): Promise<void> {
    await cacheDel(PLANS_CACHE_KEY);
}

export interface MembershipStatus {
    /** 当前生效套餐（无付费会员时为 free 档或 null） */
    plan: Plan | null;
    expiresAt: string | null;
    /** 每日配额（null 不限量） */
    chatQuotaPerDay: number | null;
    usedToday: number;
}

/** 解析用户当前会员：取 expiresAt 最晚且未过期的记录；无付费会员回退 free 档 */
export async function getMembershipStatus(userId: string): Promise<MembershipStatus> {
    const [current] = await db
        .select()
        .from(userMemberships)
        .where(and(eq(userMemberships.userId, userId), eq(userMemberships.status, 'active'), gt(userMemberships.expiresAt, new Date())))
        .orderBy(desc(userMemberships.expiresAt))
        .limit(1);

    let plan: Plan | null = null;
    if (current) {
        const [p] = await db.select().from(membershipPlans).where(eq(membershipPlans.id, current.planId));
        if (p) {
            plan = {
                id: p.id,
                code: p.code,
                name: p.name,
                description: p.description,
                chatQuotaPerDay: p.chatQuotaPerDay,
                monthlyPriceCents: p.monthlyPriceCents,
                yearlyPriceCents: p.yearlyPriceCents,
                enabled: p.enabled,
                sortOrder: p.sortOrder,
            };
        }
    }
    if (!plan) {
        const [free] = await db.select().from(membershipPlans).where(eq(membershipPlans.code, 'free'));
        if (free) {
            plan = {
                id: free.id,
                code: free.code,
                name: free.name,
                description: free.description,
                chatQuotaPerDay: free.chatQuotaPerDay,
                monthlyPriceCents: 0,
                yearlyPriceCents: null,
                enabled: true,
                sortOrder: free.sortOrder,
            };
        }
    }

    // 无套餐记录时用硬编码兜底配额，防止 free 档被误删导致全站不限量
    const quota = plan ? plan.chatQuotaPerDay : DEFAULT_DAILY_QUOTA;
    const usedToday = quota === null ? 0 : await getTodayUsage(userId);
    return { plan, expiresAt: current?.expiresAt.toISOString() ?? null, chatQuotaPerDay: quota, usedToday };
}

/** 查询用户当日用量 */
export async function getTodayUsage(userId: string, now = new Date()): Promise<number> {
    const [row] = await db
        .select({ count: usageCounters.count })
        .from(usageCounters)
        .where(and(eq(usageCounters.userId, userId), eq(usageCounters.periodKey, usagePeriodKey(now))));
    return row?.count ?? 0;
}

/**
 * 原子地消耗一次对话配额：检查 + 计数在单条 UPDATE 内完成，杜绝"检查→记账"窗口被并发击穿。
 * 超出配额抛 402；配额为 null（不限量）直接放行。发起即计费（含失败请求，防滥用）。
 */
export async function consumeChatQuota(userId: string, now = new Date()): Promise<void> {
    const status = await getMembershipStatus(userId);
    const quota = status.chatQuotaPerDay;
    if (quota === null) return;
    if (status.usedToday >= quota) {
        throw createError({ statusCode: 402, statusMessage: `今日额度已用完（${quota} 次），升级会员可获得更多额度` });
    }
    const periodKey = usagePeriodKey(now);
    const inserted = await db
        .insert(usageCounters)
        .values({ id: crypto.randomUUID(), userId, periodKey, count: 1 })
        .onConflictDoUpdate({
            target: [usageCounters.userId, usageCounters.periodKey],
            set: { count: sql`${usageCounters.count} + 1`, updatedAt: new Date() },
            // 并发护栏：计数已达配额时不更新（返回 0 行）
            setWhere: sql`${usageCounters.count} < ${quota}`,
        })
        .returning({ count: usageCounters.count });
    if (!inserted[0]) {
        throw createError({ statusCode: 402, statusMessage: `今日额度已用完（${quota} 次），升级会员可获得更多额度` });
    }
}

/**
 * 生成商户订单号：微信支付要求 `out_trade_no` 为「6-32 个字符，只能是数字、大小写字母与 -_|*，
 * 且同一商户号下唯一」。原先 `mo_${Date.now()}_${完整 UUID 去横线}` 是 49 字符，
 * 本地与 mock 渠道都看不出问题，真接微信时每一笔下单都会被渠道直接拒绝。
 *
 * 现在压到 29 字符（`mo_` + 13 位毫秒 + 12 位随机十六进制）。order_no 有 UNIQUE 约束，
 * 同毫秒撞号只会让那次下单失败报错，不会串单。
 */
export function generateOrderNo(): string {
    return `mo_${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

export function generateRefundNo(): string {
    return `rf_${Date.now()}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
}

/** 创建订单（不含支付动作）；金额以套餐快照为准，不信任客户端 */
export async function createOrder(params: {
    userId: string;
    planId: string;
    period: BillingPeriod;
    provider: string;
}): Promise<{ order: typeof orders.$inferSelect; plan: Plan }> {
    const [plan] = await db.select().from(membershipPlans).where(eq(membershipPlans.id, params.planId));
    if (!plan || !plan.enabled) {
        throw createError({ statusCode: 404, statusMessage: '套餐不存在或未开放' });
    }
    if (plan.code === 'free') {
        throw createError({ statusCode: 400, statusMessage: '免费套餐无需购买' });
    }

    const amountCents = params.period === 'yearly' ? plan.yearlyPriceCents : plan.monthlyPriceCents;
    if (amountCents === null || amountCents === undefined) {
        throw createError({ statusCode: 400, statusMessage: '该套餐不支持所选周期' });
    }
    if (amountCents <= 0) {
        throw createError({ statusCode: 400, statusMessage: '该套餐价格未配置，请联系管理员' });
    }

    const [order] = await db
        .insert(orders)
        .values({
            id: crypto.randomUUID(),
            orderNo: generateOrderNo(),
            userId: params.userId,
            planId: plan.id,
            planCode: plan.code,
            period: params.period,
            amountCents,
            provider: params.provider,
            status: 'pending',
        })
        .returning();
    if (!order) {
        throw createError({ statusCode: 500, statusMessage: '创建订单失败' });
    }
    return {
        order,
        plan: {
            id: plan.id,
            code: plan.code,
            name: plan.name,
            description: plan.description,
            chatQuotaPerDay: plan.chatQuotaPerDay,
            monthlyPriceCents: plan.monthlyPriceCents,
            yearlyPriceCents: plan.yearlyPriceCents,
            enabled: plan.enabled,
            sortOrder: plan.sortOrder,
        },
    };
}

/**
 * 支付成功 → 开通会员（幂等：订单已是 paid 直接返回）。
 * 续费从当前到期时间顺延；新购/过期从现在开始。
 * 并发安全：订单状态更新带 status='pending' 条件守卫，回调重试与前端轮询并发时只有一个事务生效。
 */
export async function activateMembership(orderNo: string, providerTradeNo?: string): Promise<typeof orders.$inferSelect> {
    const [order] = await db.select().from(orders).where(eq(orders.orderNo, orderNo));
    if (!order) throw createError({ statusCode: 404, statusMessage: '订单不存在' });
    if (order.status === 'paid') return order;
    if (order.status !== 'pending') throw createError({ statusCode: 400, statusMessage: `订单状态为 ${order.status}，不能开通` });

    const now = new Date();
    const updated = await db.transaction(async (tx) => {
        // 用户级事务锁：串行化同一用户的开通
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${order.userId}, 0))`);

        // 复查订单状态：与回调/轮询并发时，先拿到锁的一方开通，后入场的不能再用旧快照里的 pending 继续插会员
        const [latest] = await tx.select().from(orders).where(eq(orders.id, order.id));
        if (!latest) throw createError({ statusCode: 404, statusMessage: '订单不存在' });
        if (latest.status === 'paid') return null;
        if (latest.status !== 'pending') {
            throw createError({ statusCode: 400, statusMessage: `订单状态为 ${latest.status}，不能开通` });
        }

        // 当前会员在锁内读取，保证续期基准一致；仅 active 记录可参与续期（排除 revoked/expired）。
        // 同一用户被重复扣款/漏关单留下的多笔 paid 订单按支付时间先后收敛：这里以当时有效会员为基础顺延，
        // 且同一订单号只允许开通一次（userMemberships.orderId 唯一索引兜底）。
        const [existingGrant] = await tx.select({ id: userMemberships.id }).from(userMemberships).where(eq(userMemberships.orderId, order.id)).limit(1);
        if (existingGrant) return null;
        const [current] = await tx
            .select()
            .from(userMemberships)
            .where(and(eq(userMemberships.userId, order.userId), eq(userMemberships.status, 'active'), gt(userMemberships.expiresAt, now)))
            .orderBy(desc(userMemberships.expiresAt))
            .limit(1);

        const base = current ? current.expiresAt : now;
        const expiresAt = addPeriod(base, order.period === 'yearly' ? 'yearly' : 'monthly');

        // 条件更新：0 行说明并发中已被处理，直接走幂等返回
        const [claimed] = await tx
            .update(orders)
            .set({ status: 'paid', paidAt: now, providerTradeNo: providerTradeNo ?? order.providerTradeNo, updatedAt: now })
            .where(and(eq(orders.id, order.id), eq(orders.status, 'pending')))
            .returning();
        if (!claimed) return null;

        await tx.insert(userMemberships).values({
            id: crypto.randomUUID(),
            userId: order.userId,
            planId: order.planId,
            planCode: order.planCode,
            status: 'active',
            startsAt: now,
            expiresAt,
            orderId: order.id,
        });
        return claimed;
    });

    if (!updated) {
        const [paid] = await db.select().from(orders).where(eq(orders.orderNo, orderNo));
        if (!paid || paid.status !== 'paid') throw createError({ statusCode: 409, statusMessage: '订单状态冲突，请稍后重试' });
        return paid;
    }
    return updated;
}

/**
 * 同一用户「待支付订单去重」：重复点击下单/并发重试不应留下一串 pending 订单占着渠道侧单号与用户列表展示。
 * 幂等保留最近一笔（优先同套餐、同周期、同渠道），其余重复提交的 pending 订单返回给调用方，
 * 渠道侧关单（尽力而为）后本地置 closed；关不掉（用户其实已扫码/付款）就保留，交给回调与清理任务处理。
 */
export async function closeDuplicatePendingOrders(params: {
    userId: string;
    keepOrderNo: string;
    planId: string;
    period: BillingPeriod;
    provider: string;
}): Promise<number> {
    const duplicates = await db
        .select()
        .from(orders)
        .where(
            and(
                eq(orders.userId, params.userId),
                eq(orders.status, 'pending'),
                eq(orders.planId, params.planId),
                eq(orders.period, params.period),
                eq(orders.provider, params.provider),
                sql`${orders.orderNo} <> ${params.keepOrderNo}`,
            ),
        );
    let closedCount = 0;
    for (const dup of duplicates) {
        // 刚下的单不追旧单：给用户留出扫码/支付的窗口，旧单交给超时清理；
        // 只收敛创建超过 10 分钟的重复待支付订单，避免同一用户多标签页叠加出一屏待支付
        if (Date.now() - dup.createdAt.getTime() < 10 * 60 * 1000) continue;
        try {
            const provider = getPaymentProvider(dup.provider);
            const closed = await withChannelTimeout('closeOrder', () => provider.closeOrder(dup.orderNo));
            if (!closed) continue;
            const updated = await db
                .update(orders)
                .set({ status: 'closed', closedAt: new Date(), updatedAt: new Date() })
                .where(and(eq(orders.id, dup.id), eq(orders.status, 'pending')))
                .returning({ id: orders.id });
            if (updated.length) closedCount += 1;
        } catch (error) {
            logger.warn('billing.close_duplicate_failed', { orderNo: dup.orderNo, ...errorLogFields(error) });
        }
    }
    return closedCount;
}

/** 将过期会员标记为 expired（懒清理，查询时顺带执行即可） */
export async function expireStaleMemberships(userId: string): Promise<void> {
    await db
        .update(userMemberships)
        .set({ status: 'expired', updatedAt: new Date() })
        .where(and(eq(userMemberships.userId, userId), eq(userMemberships.status, 'active'), sql`${userMemberships.expiresAt} <= now()`));
}

/** 批量关单互斥：定时任务（15 分钟）与管理端手动清理共用同一闸门，避免两轮同时对同一批订单查询渠道 */
let closeStaleInFlight: Promise<number> | null = null;

/**
 * 批处理关闭超时未支付的 pending 订单（默认阈值取订单有效期 ORDER_TTL_MS，
 * 与轮询关单和管理端展示口径一致；更早关单会让仍在有效期内的二维码失效）。
 *
 * 只关闭「渠道侧确认未支付 / 已关闭」的订单：
 * - 渠道查询为 SUCCESS 时说明用户其实已付款，此时补开通而不是关单；
 * - 渠道状态未知（null/UNKNOWN）或渠道拒绝关单时保持 pending，等回调或下次清理，
 *   避免把已付款订单本地置为 closed 后回调无法再开通会员。
 */
export async function closeStalePendingOrders(olderThanMinutes = ORDER_TTL_MS / 60_000): Promise<number> {
    if (closeStaleInFlight) return closeStaleInFlight;
    const run = closeStalePendingOrdersInner(olderThanMinutes).finally(() => {
        if (closeStaleInFlight === run) closeStaleInFlight = null;
    });
    closeStaleInFlight = run;
    return run;
}

async function closeStalePendingOrdersInner(olderThanMinutes: number): Promise<number> {
    const threshold = new Date(Date.now() - olderThanMinutes * 60 * 1000);
    const staleOrders = await db
        .select()
        .from(orders)
        .where(and(eq(orders.status, 'pending'), lt(orders.createdAt, threshold)))
        // 无 orderBy 时「取哪 100 条」由数据库随意决定：一批永远处理不完的老单会随机挤掉别的单，
        // 管理端点一次按钮可能换一批样本。按创建时间最旧优先，处理进度才是单调推进的。
        .orderBy(asc(orders.createdAt))
        .limit(100);

    let count = 0;
    for (const ord of staleOrders) {
        // 单个订单的任何异常都只跳过它自己：activateMembership 在并发下会抛 400/409
        // （订单已被回调置为 paid/closed），原先它一抛就让整轮批处理中断——
        // 定时任务当轮失败，管理端点「清理超时订单」直接吃 500。
        try {
            const provider = getPaymentProvider(ord.provider);

            let remote: Awaited<ReturnType<typeof provider.queryOrder>> = null;
            try {
                remote = await withChannelTimeout('queryOrder', () => provider.queryOrder(ord.orderNo));
            } catch (error) {
                // 渠道查询失败只能跳过本单，但必须留痕：否则渠道宕机时整轮任务表现为「0 关单 0 错误」
                logger.warn('billing.query_order_failed', { orderNo: ord.orderNo, ...errorLogFields(error) });
                remote = null;
            }

            if (remote === 'SUCCESS') {
                await activateMembership(ord.orderNo);
                continue;
            }
            if (remote !== 'NOTPAY' && remote !== 'CLOSED') {
                // 渠道不可用 / 状态未知：不做本地关单
                continue;
            }

            let closed = false;
            try {
                closed = await withChannelTimeout('closeOrder', () => provider.closeOrder(ord.orderNo));
            } catch (error) {
                logger.warn('billing.close_order_failed', { orderNo: ord.orderNo, ...errorLogFields(error) });
                closed = false;
            }
            if (!closed) continue;

            // 带 status='pending' 条件：remote 查询/closeOrder 是异步网络调用，期间支付回调可能已把订单
            // 置为 paid。无条件覆盖会把已开通会员的订单改回 closed，导致权益与订单状态不一致。
            const updated = await db
                .update(orders)
                .set({ status: 'closed', closedAt: new Date(), updatedAt: new Date() })
                .where(and(eq(orders.id, ord.id), eq(orders.status, 'pending')))
                .returning({ id: orders.id });
            if (updated.length) count++;
        } catch (error) {
            logger.error('billing.close_stale_order_failed', { orderNo: ord.orderNo, ...errorLogFields(error) });
        }
    }
    return count;
}

/**
 * 退款确认入账（幂等）：将订单置为 refunded，撤销本单对应会员权益，
 * 并回收后续在此基础上叠加延期的会员有效期。
 */
export async function finalizeRefundedOrder(orderNo: string, options: { refundNo?: string; reason?: string } = {}): Promise<typeof orders.$inferSelect> {
    const [existing] = await db.select().from(orders).where(eq(orders.orderNo, orderNo));
    if (!existing) throw createError({ statusCode: 404, statusMessage: '订单不存在' });
    if (existing.status === 'refunded') return existing;
    if (existing.status !== 'paid') {
        throw createError({ statusCode: 400, statusMessage: `订单状态为 ${existing.status}，仅已支付订单可确认退款` });
    }

    const now = new Date();
    const updated = await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${existing.userId}, 0))`);

        const [order] = await tx.select().from(orders).where(eq(orders.orderNo, orderNo));
        if (!order) throw createError({ statusCode: 404, statusMessage: '订单不存在' });
        if (order.status === 'refunded') return order;
        if (order.status !== 'paid') {
            throw createError({ statusCode: 400, statusMessage: `订单状态为 ${order.status}，仅已支付订单可确认退款` });
        }

        const [claimed] = await tx
            .update(orders)
            .set({
                status: 'refunded',
                refundNo: options.refundNo ?? order.refundNo,
                refundReason: options.reason ?? order.refundReason,
                refundedAt: now,
                updatedAt: now,
            })
            .where(and(eq(orders.id, order.id), eq(orders.status, 'paid')))
            .returning();
        if (!claimed) return null;

        const [granted] = await tx.select().from(userMemberships).where(eq(userMemberships.orderId, order.id)).limit(1);
        if (granted) {
            await tx.update(userMemberships).set({ status: 'revoked', updatedAt: now }).where(eq(userMemberships.id, granted.id));

            // 沿有效期时间链重算：只回拨真正基于该笔会员有效期链叠加的后续记录，
            // 从被退订单的到期时间开始顺时间链追踪，遇到独立新购（startsAt 落在链末之后）立即停止，
            // 避免把「本单已过期后用户另行新购」的独立周期误扣时长。
            const candidateRows = await tx
                .select()
                .from(userMemberships)
                .where(and(eq(userMemberships.userId, order.userId), eq(userMemberships.status, 'active'), gt(userMemberships.startsAt, granted.startsAt)))
                .orderBy(asc(userMemberships.startsAt), asc(userMemberships.createdAt));

            const stackedRows: (typeof userMemberships.$inferSelect)[] = [];
            let chainEnd = granted.expiresAt;
            for (const row of candidateRows) {
                if (row.startsAt < chainEnd) {
                    stackedRows.push(row);
                    if (row.expiresAt > chainEnd) chainEnd = row.expiresAt;
                } else {
                    break;
                }
            }

            // 被退会员实际贡献的时长 = 它的 expiresAt − 它的续期基准。
            // 基准优先取开通时仍有效的更早会员到期时间（expiresAt > 它的 startsAt），无前置会员时取它的开通时刻。
            // 之前按「每行都减去被退订单的周期」回拨：退一笔年费时，链上叠加的月费会员也会被扣掉一整年，
            // 直接变成已过期（用户剩余的付费周期被吞掉）。现在所有叠加行统一回退被退会员的实际时长。
            const [previous] = await tx
                .select()
                .from(userMemberships)
                .where(
                    and(
                        eq(userMemberships.userId, order.userId),
                        eq(userMemberships.status, 'active'),
                        lt(userMemberships.startsAt, granted.startsAt),
                        gt(userMemberships.expiresAt, granted.startsAt),
                    ),
                )
                .orderBy(desc(userMemberships.expiresAt))
                .limit(1);
            const grantedBase = previous ? previous.expiresAt : granted.startsAt;
            const shiftMs = Math.max(0, granted.expiresAt.getTime() - grantedBase.getTime());
            for (const row of stackedRows) {
                const nextExpires = new Date(row.expiresAt.getTime() - shiftMs);
                await tx
                    .update(userMemberships)
                    .set({
                        expiresAt: nextExpires,
                        status: nextExpires <= now ? 'expired' : 'active',
                        updatedAt: now,
                    })
                    .where(eq(userMemberships.id, row.id));
            }
        }

        return claimed;
    });

    if (!updated) {
        const [reloaded] = await db.select().from(orders).where(eq(orders.orderNo, orderNo));
        if (!reloaded || reloaded.status !== 'refunded') {
            throw createError({ statusCode: 409, statusMessage: '订单退款状态冲突，请稍后重试' });
        }
        return reloaded;
    }
    return updated;
}

const refundInFlight = new Set<string>();

async function acquireRefundGuard(orderNo: string): Promise<() => Promise<void>> {
    if (refundInFlight.has(orderNo)) {
        throw createError({ statusCode: 409, statusMessage: '该订单退款请求正在处理中，请勿重复提交' });
    }
    refundInFlight.add(orderNo);
    const lockKey = `lock:refund:${orderNo}`;
    const lockToken = crypto.randomUUID();
    const client = await getRedisClient().catch(() => null);
    if (client) {
        const acquired = await client.set(lockKey, lockToken, { NX: true, PX: 30_000 }).catch(() => null);
        if (!acquired) {
            refundInFlight.delete(orderNo);
            throw createError({ statusCode: 409, statusMessage: '该订单退款请求正在处理中，请勿重复提交' });
        }
    }
    return async () => {
        refundInFlight.delete(orderNo);
        if (client) {
            await client
                .eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", {
                    keys: [lockKey],
                    arguments: [lockToken],
                })
                .catch(() => undefined);
        }
    };
}

/** 管理员主动发起全额退款（同订单并发保护：进程内集合 + Redis 锁） */
export async function requestOrderRefund(
    orderNo: string,
    rawReason?: string,
): Promise<{ ok: true; status: string; refundNo: string; refundStatus: string; order: typeof orders.$inferSelect }> {
    const releaseGuard = await acquireRefundGuard(orderNo);
    try {
        const [order] = await db.select().from(orders).where(eq(orders.orderNo, orderNo));
        if (!order) throw createError({ statusCode: 404, statusMessage: '订单不存在' });
        if (order.status === 'refunded') {
            return {
                ok: true,
                status: 'refunded',
                refundNo: order.refundNo ?? '',
                refundStatus: 'SUCCESS',
                order,
            };
        }
        if (order.status !== 'paid') {
            throw createError({ statusCode: 400, statusMessage: `订单当前状态为 ${order.status}，仅已支付订单可发起退款` });
        }

        const provider = getPaymentProvider(order.provider);
        if (typeof provider.refund !== 'function') {
            throw createError({ statusCode: 400, statusMessage: `支付渠道 ${order.provider} 暂不支持原路退款` });
        }

        const reason = rawReason?.trim().slice(0, 80) || undefined;
        let refundNo = order.refundNo || '';
        /** 渠道侧已关闭/异常的旧退款单号：需要原子替换为新号，而不能被「refund_no IS NULL」条件挡住后继续沿用旧号 */
        let staleRefundNo: string | null = null;
        // 若先前已向渠道提交过退款且尚在处理中，优先查一次状态并用同一退款单号做幂等重试
        if (refundNo && typeof provider.queryRefund === 'function') {
            const existingRefund = await withChannelTimeout('queryRefund', () => provider.queryRefund!(refundNo));
            if (existingRefund?.status === 'SUCCESS') {
                const finalized = await finalizeRefundedOrder(order.orderNo, { refundNo: existingRefund.refundNo, reason });
                return { ok: true, status: 'refunded', refundNo: existingRefund.refundNo, refundStatus: 'SUCCESS', order: finalized };
            }
            if (existingRefund?.status === 'PROCESSING') {
                return { ok: true, status: order.status, refundNo: existingRefund.refundNo, refundStatus: 'PROCESSING', order };
            }
            // 先前退款单已关闭/异常时允许重新生成退款单号再试
            if (existingRefund?.status === 'CLOSED' || existingRefund?.status === 'ABNORMAL') {
                staleRefundNo = refundNo;
                refundNo = '';
            }
        }

        if (!refundNo) {
            refundNo = generateRefundNo();
            // 调用外部支付渠道前先原子写入 refundNo，防止进程抖动或重试导致生成多笔退款单号；
            // 旧退款单已关闭时允许以「refund_no 仍等于旧值」为条件替换，否则 //isNull 条件永远失败、会误用旧单号重试
            const refundNoCondition = staleRefundNo ? or(isNull(orders.refundNo), eq(orders.refundNo, staleRefundNo)) : isNull(orders.refundNo);
            const [claimed] = await db
                .update(orders)
                .set({ refundNo, refundReason: reason ?? order.refundReason, updatedAt: new Date() })
                .where(and(eq(orders.id, order.id), eq(orders.status, 'paid'), refundNoCondition))
                .returning({ refundNo: orders.refundNo });
            if (!claimed) {
                const [latest] = await db.select().from(orders).where(eq(orders.id, order.id));
                if (latest?.status === 'refunded') {
                    return { ok: true, status: 'refunded', refundNo: latest.refundNo ?? refundNo, refundStatus: 'SUCCESS', order: latest };
                }
                if (latest?.refundNo) refundNo = latest.refundNo;
            }
        } else {
            await db
                .update(orders)
                .set({ refundNo, refundReason: reason ?? order.refundReason, updatedAt: new Date() })
                .where(and(eq(orders.id, order.id), eq(orders.status, 'paid')));
        }

        let channelRes;
        try {
            channelRes = await withChannelTimeout('refund', () =>
                provider.refund!({
                    orderNo: order.orderNo,
                    refundNo,
                    amountCents: order.amountCents,
                    reason,
                    providerTradeNo: order.providerTradeNo ?? undefined,
                }),
            );
        } catch (error) {
            logger.error('billing.refund_request_failed', { orderNo: order.orderNo, refundNo, ...errorLogFields(error) });
            throw createError({ statusCode: 502, statusMessage: '支付渠道退款失败，请检查渠道配置或稍后重试' });
        }

        if (channelRes.status === 'CLOSED' || channelRes.status === 'ABNORMAL') {
            throw createError({ statusCode: 502, statusMessage: `支付渠道退款异常（${channelRes.status}）` });
        }

        if (channelRes.status === 'SUCCESS') {
            const finalized = await finalizeRefundedOrder(order.orderNo, { refundNo: channelRes.refundNo, reason });
            return {
                ok: true,
                status: 'refunded',
                refundNo: channelRes.refundNo,
                refundStatus: 'SUCCESS',
                order: finalized,
            };
        }

        // PROCESSING：记录商户退款单号并等待微信 REFUND.SUCCESS 回调（或再次查询收敛）
        const [pendingRow] = await db
            .update(orders)
            .set({ refundNo: channelRes.refundNo, refundReason: reason ?? order.refundReason, updatedAt: new Date() })
            .where(eq(orders.id, order.id))
            .returning();

        return {
            ok: true,
            status: pendingRow?.status ?? order.status,
            refundNo: channelRes.refundNo,
            refundStatus: 'PROCESSING',
            order: pendingRow ?? order,
        };
    } finally {
        await releaseGuard();
    }
}
