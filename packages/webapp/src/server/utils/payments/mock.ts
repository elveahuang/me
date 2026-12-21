import type { CreatePaymentResult, PaymentContext, PaymentProvider, RefundChannelResult, RefundRequest } from './types';
import { WechatPayProvider } from './wechat';

/**
 * 模拟支付渠道：createPayment 直接返回 mock 模式，前端轮询订单状态时由
 * POST /api/billing/orders/:orderNo/mock-pay 将订单置为已支付，
 * 让下单 → 支付 → 开通会员的全流程可以在没有微信支付商户号的环境里跑通。
 *
 * 开关语义（下单、渠道列表、mock-pay 三个入口共用同一判断，见 payments/index.ts 的 canUseMockPay）：
 * - MOCK_PAY_ENABLED=true：可用；生产环境下仅限管理员联调；
 * - MOCK_PAY_ENABLED=false：不可用；
 * - 未设置：只在明确的开发模式（NODE_ENV=development）且微信支付凭据不全时自动兜底。
 *   NODE_ENV 缺失一律按不可用处理（fail-closed）：用其它方式直接跑构建产物时，不能让 mock 渠道悄悄放行。
 */
export class MockPayProvider implements PaymentProvider {
    code = 'mock';

    isConfigured(): boolean {
        const flag = process.env.MOCK_PAY_ENABLED;
        if (flag === 'true') return true;
        if (flag === 'false' || process.env.NODE_ENV === 'production') return false;
        return process.env.NODE_ENV === 'development' && !WechatPayProvider.shared().isConfigured();
    }

    async createPayment(_ctx: PaymentContext): Promise<CreatePaymentResult> {
        return { provider: this.code, mode: 'mock' };
    }

    async queryOrder(): Promise<'SUCCESS' | 'NOTPAY' | 'CLOSED' | 'UNKNOWN' | null> {
        // mock 订单在 mock-pay 前始终概念上"未支付"
        return 'NOTPAY';
    }

    async closeOrder(): Promise<boolean> {
        return true;
    }

    async refund(req: RefundRequest): Promise<RefundChannelResult> {
        return {
            refundId: `mock_ref_${req.refundNo}`,
            refundNo: req.refundNo,
            status: 'SUCCESS',
        };
    }

    async queryRefund(refundNo: string): Promise<RefundChannelResult | null> {
        return {
            refundId: `mock_ref_${refundNo}`,
            refundNo,
            status: 'SUCCESS',
        };
    }
}
