import type { BillingPeriod, OrderRecord, OrdersResponse, OrderStatus } from '@commons/contract';
import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { orders } from '../db/schema';
import { activateMembership, createOrder, expireStaleMemberships, finalizeRefundedOrder, getMembershipStatus, ORDER_TTL_MS } from '../utils/billing';
import { getClientIp } from '../utils/client-ip';
import { db } from '../utils/db';
import { createApiError } from '../utils/errors';
import { requireUser } from '../utils/guard';
import { getPaymentProvider, resolvePaymentProviderCode } from '../utils/payments';
import { WechatPayProvider } from '../utils/payments/wechat';
import { rateLimit } from '../utils/rate-limit';
import { readCappedBodyText, readCappedJsonBody } from '../utils/request-body';
import { getWechatOpenid } from '../utils/wechat';

const CreateOrderSchema = z.object({
    planId: z.string().min(1),
    period: z.enum(['monthly', 'yearly']),
    provider: z.string().max(20).optional(),
});

const toOrderRecord = (row: typeof orders.$inferSelect): OrderRecord => ({
    id: row.id,
    orderNo: row.orderNo,
    planId: row.planId,
    planCode: row.planCode,
    period: row.period as BillingPeriod,
    amountCents: row.amountCents,
    status: row.status as OrderStatus,
    provider: row.provider,
    providerTradeNo: row.providerTradeNo,
    payInfo: row.payInfo,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    closedAt: row.closedAt ? row.closedAt.toISOString() : undefined,
    refundNo: row.refundNo ?? null,
    refundReason: row.refundReason ?? null,
    refundedAt: row.refundedAt ? row.refundedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
});

const MAX_NOTIFY_BODY_BYTES = 256 * 1024;

export const billingRouter = new Hono()
    /** 当前用户会员权益状态 */
    .get('/membership', async (c) => {
        const session = await requireUser(c);
        await expireStaleMemberships(session.user.id);
        return c.json(await getMembershipStatus(session.user.id));
    })
    /** 我的订单列表（最近 50 条） */
    .get('/orders', async (c) => {
        const session = await requireUser(c);
        const list = await db.select().from(orders).where(eq(orders.userId, session.user.id)).orderBy(desc(orders.createdAt)).limit(50);
        const body: OrdersResponse = { orders: list.map(toOrderRecord) };
        return c.json(body);
    })
    /** 创建支付订单 */
    .post('/orders', async (c) => {
        const session = await requireUser(c);
        const limited = await rateLimit(`orders:${session.user.id}`, 10, 60_000);
        if (!limited.ok) {
            throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
        }

        const body = (await readCappedJsonBody<Record<string, unknown>>(c)) ?? {};
        const parsed = CreateOrderSchema.safeParse(body);
        if (!parsed.success) {
            throw createApiError({ statusCode: 400, statusMessage: `参数错误: ${parsed.error.issues[0]?.message ?? ''}` });
        }
        const { planId, period } = parsed.data;

        const providerCode = resolvePaymentProviderCode(parsed.data.provider ?? 'auto');
        if (!providerCode) {
            throw createApiError({ statusCode: 400, statusMessage: '当前没有可用的支付渠道，请联系管理员配置微信支付' });
        }
        const paymentProvider = getPaymentProvider(providerCode);

        const { order } = await createOrder({ userId: session.user.id, planId, period, provider: providerCode });
        const openid = await getWechatOpenid(session.user.id);
        let payment: Awaited<ReturnType<typeof paymentProvider.createPayment>>;
        try {
            payment = await paymentProvider.createPayment({
                orderNo: order.orderNo,
                description: `会员订阅 ${order.planCode} ${period}`,
                amountCents: order.amountCents,
                userAgent: c.req.header('user-agent') ?? '',
                openid: openid ?? undefined,
                clientIp: getClientIp(c),
            });
        } catch (error) {
            await db
                .update(orders)
                .set({ status: 'closed', closedAt: new Date(), updatedAt: new Date() })
                .where(and(eq(orders.id, order.id), eq(orders.status, 'pending')));
            console.error('[billing] 支付渠道下单失败:', error);
            throw createApiError({ statusCode: 502, statusMessage: '支付渠道暂时不可用，请稍后重试' });
        }

        await db
            .update(orders)
            .set({
                payInfo: { mode: payment.mode, payUrl: payment.payUrl ?? null, jsapiParams: payment.jsapiParams ?? null },
                updatedAt: new Date(),
            })
            .where(eq(orders.id, order.id));

        return c.json(
            {
                orderNo: order.orderNo,
                status: order.status,
                provider: providerCode,
                mode: payment.mode,
                payUrl: payment.payUrl,
                jsapiParams: payment.jsapiParams,
                amountCents: order.amountCents,
                planCode: order.planCode,
                period,
            },
            201,
        );
    })
    /** 查询订单状态并同步渠道侧状态 */
    .get('/orders/:orderNo', async (c) => {
        const session = await requireUser(c);
        const orderNo = c.req.param('orderNo');

        const [order] = await db
            .select()
            .from(orders)
            .where(and(eq(orders.orderNo, orderNo), eq(orders.userId, session.user.id)));
        if (!order) {
            throw createApiError({ statusCode: 404, statusMessage: '订单不存在' });
        }

        let status = order.status;
        if (status === 'pending') {
            const canSync = await rateLimit(`order-sync:${order.orderNo}`, 45, 60_000);
            if (canSync.ok) {
                const provider = getPaymentProvider(order.provider);
                const expired = Date.now() - new Date(order.createdAt).getTime() > ORDER_TTL_MS;
                const remote = await provider.queryOrder(order.orderNo);
                if (remote === 'SUCCESS') {
                    const paid = await activateMembership(order.orderNo);
                    status = paid.status;
                } else if (expired && (remote === 'NOTPAY' || remote === 'CLOSED')) {
                    const closed = await provider.closeOrder(order.orderNo);
                    if (closed) {
                        const updated = await db
                            .update(orders)
                            .set({ status: 'closed', closedAt: new Date(), updatedAt: new Date() })
                            .where(and(eq(orders.id, order.id), eq(orders.status, 'pending')))
                            .returning({ status: orders.status });
                        if (updated.length) {
                            status = 'closed';
                        } else {
                            const [current] = await db.select({ status: orders.status }).from(orders).where(eq(orders.id, order.id));
                            status = current?.status ?? status;
                        }
                    }
                }
            }
        }

        const payInfo = (order.payInfo ?? {}) as {
            mode?: string;
            payUrl?: string | null;
            jsapiParams?: Record<string, string> | null;
        };

        return c.json({
            orderNo: order.orderNo,
            status,
            provider: order.provider,
            planCode: order.planCode,
            period: order.period,
            amountCents: order.amountCents,
            mode: payInfo.mode ?? null,
            payUrl: payInfo.payUrl ?? null,
            jsapiParams: payInfo.jsapiParams ?? null,
            paidAt: order.paidAt,
            createdAt: order.createdAt,
        });
    })
    /** 开发环境模拟支付 */
    .post('/orders/:orderNo/mock-pay', async (c) => {
        const session = await requireUser(c);
        const orderNo = c.req.param('orderNo');

        const [order] = await db
            .select()
            .from(orders)
            .where(and(eq(orders.orderNo, orderNo), eq(orders.userId, session.user.id)));
        if (!order) {
            throw createApiError({ statusCode: 404, statusMessage: '订单不存在' });
        }
        if (order.provider !== 'mock') {
            throw createApiError({ statusCode: 400, statusMessage: '仅模拟渠道订单支持 mock 支付' });
        }

        if (process.env.NODE_ENV === 'production' && process.env.MOCK_PAY_ENABLED !== 'true') {
            throw createApiError({ statusCode: 403, statusMessage: '生产环境禁用模拟支付' });
        }

        const paid = await activateMembership(order.orderNo, `mock_${Date.now()}`);
        return c.json({ ok: true, status: paid.status });
    });

export const payNotifyRouter = new Hono()
    /** 微信支付回调通知 */
    .post('/notify/wechat', async (c) => {
        const declared = Number(c.req.header('content-length'));
        if (Number.isInteger(declared) && declared > MAX_NOTIFY_BODY_BYTES) {
            throw createApiError({ statusCode: 413, statusMessage: '请求体过大' });
        }
        const body = await readCappedBodyText(c, MAX_NOTIFY_BODY_BYTES);

        try {
            const sdk = await WechatPayProvider.shared().ready();
            if (!sdk) {
                return c.json({ code: 'FAIL', message: '微信支付未配置' }, 500);
            }

            const result = await sdk.webhook.verify({
                headers: {
                    'wechatpay-signature': c.req.header('wechatpay-signature') ?? '',
                    'wechatpay-timestamp': c.req.header('wechatpay-timestamp') ?? '',
                    'wechatpay-nonce': c.req.header('wechatpay-nonce') ?? '',
                    'wechatpay-serial': c.req.header('wechatpay-serial') ?? '',
                },
                body,
            });

            if (!result.success) {
                console.error('[wechat-pay] 回调验签失败:', JSON.stringify(result));
                return c.json({ code: 'FAIL', message: '验签失败' }, 500);
            }

            if (result.eventType === 'TRANSACTION.SUCCESS') {
                const data = result.decryptedData as
                    { out_trade_no?: string; transaction_id?: string; amount?: { total?: number; payer_total?: number } } | undefined;
                if (data?.out_trade_no) {
                    const [order] = await db.select({ amountCents: orders.amountCents }).from(orders).where(eq(orders.orderNo, data.out_trade_no));
                    if (!order) {
                        console.error('[wechat-pay] 收到未知订单的支付通知:', data.out_trade_no, data.transaction_id);
                        return c.json({ code: 'SUCCESS', message: '已忽略未知订单' });
                    }
                    if (typeof data.amount?.total !== 'number') {
                        console.error('[wechat-pay] 回调缺少 amount.total，拒绝入账:', data.out_trade_no);
                        return c.json({ code: 'FAIL', message: '金额字段缺失' }, 500);
                    }
                    if (order.amountCents !== data.amount.total) {
                        console.error('[wechat-pay] 回调金额不一致:', data.out_trade_no, data.amount.total, '!=', order.amountCents);
                        return c.json({ code: 'FAIL', message: '金额不一致' }, 500);
                    }
                    await activateMembership(data.out_trade_no, data.transaction_id);
                }
            } else if (result.eventType === 'REFUND.SUCCESS') {
                const data = result.decryptedData as
                    | {
                          out_trade_no?: string;
                          out_refund_no?: string;
                          refund_status?: string;
                          amount?: { refund?: number; total?: number };
                      }
                    | undefined;
                if (data?.out_trade_no && data.refund_status === 'SUCCESS') {
                    const [order] = await db.select({ amountCents: orders.amountCents }).from(orders).where(eq(orders.orderNo, data.out_trade_no));
                    if (!order) {
                        console.error('[wechat-pay] 收到未知订单的退款通知:', data.out_trade_no, data.out_refund_no);
                        return c.json({ code: 'SUCCESS', message: '已忽略未知订单' });
                    }
                    if (typeof data.amount?.refund === 'number' && data.amount.refund > order.amountCents) {
                        console.error('[wechat-pay] 退款回调金额异常:', data.out_trade_no, data.amount.refund, '>', order.amountCents);
                        return c.json({ code: 'FAIL', message: '退款金额异常' }, 500);
                    }
                    await finalizeRefundedOrder(data.out_trade_no, { refundNo: data.out_refund_no });
                }
            } else if (result.eventType === 'REFUND.CLOSED') {
                const data = result.decryptedData as { out_trade_no?: string; out_refund_no?: string } | undefined;
                console.warn('[wechat-pay] 微信退款已关闭:', data?.out_trade_no, data?.out_refund_no);
            }

            return c.json({ code: 'SUCCESS', message: '成功' });
        } catch (e) {
            console.error('[wechat-pay] 回调处理异常:', e);
            return c.json({ code: 'FAIL', message: '处理失败' }, 500);
        }
    });
