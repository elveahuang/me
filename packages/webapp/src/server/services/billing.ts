import type { BillingPeriod, OrderRecord, OrdersResponse, OrderStatus } from '@commons/contract';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { orders } from '../db/schema';
import type { ApiContext } from '../utils/api-context';
import {
    activateMembership,
    closeDuplicatePendingOrders,
    createOrder,
    expireStaleMemberships,
    finalizeRefundedOrder,
    getMembershipStatus,
    ORDER_TTL_MS,
} from '../utils/billing';
import { getClientIp } from '../utils/client-ip';
import { db } from '../utils/db';
import { readEnv } from '../utils/env';
import { createApiError } from '../utils/errors';
import { requireUser } from '../utils/guard';
import { errorLogFields, logger } from '../utils/logger';
import { canUseMockPay, getPaymentProvider, resolvePaymentProviderCode, withChannelTimeout } from '../utils/payments';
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
/** 微信支付回调允许的最大时钟偏差（秒）：微信官方要求 5 分钟内，超出即拒绝，防旧回调被截获重放 */
const NOTIFY_MAX_SKEW_SEC = 5 * 60;

export async function handleGetBillingMembership(c: ApiContext) {
    const session = await requireUser(c);
    await expireStaleMemberships(session.user.id);
    return c.json(await getMembershipStatus(session.user.id));
}

export async function handleGetBillingOrders(c: ApiContext) {
    const session = await requireUser(c);
    const list = await db.select().from(orders).where(eq(orders.userId, session.user.id)).orderBy(desc(orders.createdAt)).limit(50);
    const body: OrdersResponse = { orders: list.map(toOrderRecord) };
    return c.json(body);
}

export async function handlePostBillingOrders(c: ApiContext) {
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

    const providerCode = resolvePaymentProviderCode(parsed.data.provider ?? 'auto', session.user.role);
    if (!providerCode) {
        throw createApiError({ statusCode: 400, statusMessage: '当前没有可用的支付渠道，请联系管理员配置微信支付' });
    }
    const paymentProvider = getPaymentProvider(providerCode);

    const { order } = await createOrder({ userId: session.user.id, planId, period, provider: providerCode });
    // 同一用户对同套餐同渠道的旧待支付订单：新单落库后顺手收敛（超过 10 分钟的尽力关单，最多多留几分钟展示）
    void closeDuplicatePendingOrders({ userId: session.user.id, keepOrderNo: order.orderNo, planId: order.planId, period, provider: providerCode }).catch(
        (error) => logger.warn('billing.close_duplicate_pending_failed', { orderNo: order.orderNo, ...errorLogFields(error) }),
    );
    const openid = await getWechatOpenid(session.user.id);
    let payment: Awaited<ReturnType<typeof paymentProvider.createPayment>>;
    try {
        payment = await withChannelTimeout('createPayment', () =>
            paymentProvider.createPayment({
                orderNo: order.orderNo,
                description: `会员订阅 ${order.planCode} ${period}`,
                amountCents: order.amountCents,
                userAgent: c.req.header('user-agent') ?? '',
                openid: openid ?? undefined,
                clientIp: getClientIp(c),
            }),
        );
    } catch (error) {
        await db
            .update(orders)
            .set({ status: 'closed', closedAt: new Date(), updatedAt: new Date() })
            .where(and(eq(orders.id, order.id), eq(orders.status, 'pending')));
        logger.error('billing.create_payment_failed', { orderNo: order.orderNo, provider: providerCode, ...errorLogFields(error) });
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
}

export async function handleGetBillingOrdersOrderNo(c: ApiContext) {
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
            let remote: Awaited<ReturnType<typeof provider.queryOrder>> = null;
            try {
                remote = await withChannelTimeout('queryOrder', () => provider.queryOrder(order.orderNo));
            } catch (error) {
                logger.warn('billing.poll_query_order_failed', { orderNo: order.orderNo, ...errorLogFields(error) });
            }
            if (remote === 'SUCCESS') {
                const paid = await activateMembership(order.orderNo);
                status = paid.status;
            } else if (expired && (remote === 'NOTPAY' || remote === 'CLOSED')) {
                let closed = false;
                try {
                    closed = await withChannelTimeout('closeOrder', () => provider.closeOrder(order.orderNo));
                } catch (error) {
                    logger.warn('billing.poll_close_order_failed', { orderNo: order.orderNo, ...errorLogFields(error) });
                }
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
}

export async function handlePostBillingOrdersOrderNoMockPay(c: ApiContext) {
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
    // mock-pay 会把订单直接置为已支付：生产环境即使开了 MOCK_PAY_ENABLED 也只允许管理员联调
    if (!canUseMockPay(session.user.role)) {
        throw createApiError({ statusCode: 403, statusMessage: '模拟支付仅限管理员联调' });
    }

    const paid = await activateMembership(order.orderNo, `mock_${Date.now()}`);
    return c.json({ ok: true, status: paid.status });
}

export async function handlePostPayNotifyWechat(c: ApiContext) {
    const declared = Number(c.req.header('content-length'));
    if (Number.isInteger(declared) && declared > MAX_NOTIFY_BODY_BYTES) {
        throw createApiError({ statusCode: 413, statusMessage: '请求体过大' });
    }
    // 回调时间是微信侧签名覆盖的字段之一：超过 5 分钟的请求即使签名有效也拒绝，防止旧回调被截获后重放
    const timestampHeader = c.req.header('wechatpay-timestamp') ?? '';
    const timestamp = Number(timestampHeader);
    if (!Number.isFinite(timestamp) || !timestampHeader.trim() || Math.abs(Date.now() / 1000 - timestamp) > NOTIFY_MAX_SKEW_SEC) {
        logger.warn('wechat_pay.notify_timestamp_out_of_window', { timestamp: timestampHeader.slice(0, 20) });
        return c.json({ code: 'FAIL', message: '回调时间戳超出允许窗口' }, 400);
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
                'wechatpay-timestamp': timestampHeader,
                'wechatpay-nonce': c.req.header('wechatpay-nonce') ?? '',
                'wechatpay-serial': c.req.header('wechatpay-serial') ?? '',
            },
            body,
        });

        if (!result.success) {
            logger.error('wechat_pay.webhook_verify_failed', { result: JSON.stringify(result) });
            return c.json({ code: 'FAIL', message: '验签失败' }, 500);
        }

        // 验签只证明报文来自微信，不证明它打给的是本商户：按回调里的商户号核对当前配置
        const mchId = readEnv('WECHAT_PAY_MCH_ID');
        const appId = readEnv('WECHAT_PAY_APP_ID');
        const verified = result.decryptedData as { mchid?: string; appid?: string } | undefined;
        if (verified?.mchid && mchId && verified.mchid !== mchId) {
            logger.error('wechat_pay.notify_mchid_mismatch', { notified: verified.mchid, configured: mchId });
            return c.json({ code: 'FAIL', message: '商户号不匹配' }, 500);
        }
        if (verified?.appid && appId && verified.appid !== appId) {
            logger.error('wechat_pay.notify_appid_mismatch', { notified: verified.appid, configured: appId });
            return c.json({ code: 'FAIL', message: '应用标识不匹配' }, 500);
        }

        if (result.eventType === 'TRANSACTION.SUCCESS') {
            const data = result.decryptedData as
                { out_trade_no?: string; transaction_id?: string; amount?: { total?: number; payer_total?: number } } | undefined;
            if (data?.out_trade_no) {
                const [order] = await db
                    .select({ amountCents: orders.amountCents, provider: orders.provider })
                    .from(orders)
                    .where(eq(orders.orderNo, data.out_trade_no));
                if (!order) {
                    logger.error('wechat_pay.unknown_order_payment_notify', {
                        orderNo: data.out_trade_no,
                        transactionId: data.transaction_id,
                    });
                    return c.json({ code: 'SUCCESS', message: '已忽略未知订单' });
                }
                if (order.provider !== 'wechat') {
                    logger.error('wechat_pay.notify_provider_mismatch', { orderNo: data.out_trade_no, provider: order.provider });
                    return c.json({ code: 'FAIL', message: '订单支付渠道不匹配' }, 500);
                }
                if (typeof data.amount?.total !== 'number') {
                    logger.error('wechat_pay.notify_missing_amount', { orderNo: data.out_trade_no });
                    return c.json({ code: 'FAIL', message: '金额字段缺失' }, 500);
                }
                if (order.amountCents !== data.amount.total) {
                    logger.error('wechat_pay.notify_amount_mismatch', {
                        orderNo: data.out_trade_no,
                        notifiedTotal: data.amount.total,
                        orderAmountCents: order.amountCents,
                    });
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
                const [order] = await db
                    .select({ amountCents: orders.amountCents, provider: orders.provider })
                    .from(orders)
                    .where(eq(orders.orderNo, data.out_trade_no));
                if (!order) {
                    logger.error('wechat_pay.unknown_order_refund_notify', { orderNo: data.out_trade_no, refundNo: data.out_refund_no });
                    return c.json({ code: 'SUCCESS', message: '已忽略未知订单' });
                }
                if (order.provider !== 'wechat') {
                    logger.error('wechat_pay.refund_notify_provider_mismatch', { orderNo: data.out_trade_no, provider: order.provider });
                    return c.json({ code: 'FAIL', message: '订单支付渠道不匹配' }, 500);
                }
                // 只受理全额退款：本平台不提供部分退款入口，别处发起的部分退款若回拨整期会员会白送剩余周期
                if (typeof data.amount?.refund !== 'number' || data.amount.refund !== order.amountCents) {
                    logger.error('wechat_pay.partial_refund_notify_rejected', {
                        orderNo: data.out_trade_no,
                        refundAmount: data.amount?.refund,
                        orderAmountCents: order.amountCents,
                    });
                    return c.json({ code: 'FAIL', message: '部分退款不自动撤销会员，请人工核对' }, 500);
                }
                await finalizeRefundedOrder(data.out_trade_no, { refundNo: data.out_refund_no });
            }
        } else if (result.eventType === 'REFUND.CLOSED') {
            const data = result.decryptedData as { out_trade_no?: string; out_refund_no?: string } | undefined;
            logger.warn('wechat_pay.refund_closed', { orderNo: data?.out_trade_no, refundNo: data?.out_refund_no });
        }

        return c.json({ code: 'SUCCESS', message: '成功' });
    } catch (e) {
        logger.error('wechat_pay.webhook_failed', errorLogFields(e));
        return c.json({ code: 'FAIL', message: '处理失败' }, 500);
    }
}
