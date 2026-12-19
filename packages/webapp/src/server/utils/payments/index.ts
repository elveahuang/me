import { createApiError as createError } from '../errors';
import { MockPayProvider } from './mock';
import type { PaymentProvider } from './types';
import { WechatPayProvider } from './wechat';

/** 支付渠道调用的统一超时：渠道 SDK 默认无超时，挂起会把订单轮询、清理任务与退款流程一起卡死 */
export const PAYMENT_CHANNEL_TIMEOUT_MS = 15_000;

export class PaymentChannelTimeoutError extends Error {
    constructor(operation: string) {
        super(`支付渠道 ${operation} 超时（${PAYMENT_CHANNEL_TIMEOUT_MS}ms）`);
        this.name = 'PaymentChannelTimeoutError';
    }
}

/**
 * 给渠道调用加超时。超时后放弃等待并抛 PaymentChannelTimeoutError；底层 promise 仍可能晚到，
 * 因此这里不取消它，只把竞速落败后的拒绝接住，避免 unhandledRejection 打挂进程。
 */
export async function withChannelTimeout<T>(operation: string, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new PaymentChannelTimeoutError(operation)), PAYMENT_CHANNEL_TIMEOUT_MS);
    try {
        const work = run(controller.signal);
        work.catch(() => undefined);
        return await Promise.race([
            work,
            new Promise<never>((_, reject) => {
                controller.signal.addEventListener('abort', () => reject(new PaymentChannelTimeoutError(operation)), { once: true });
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

const providers = new Map<string, PaymentProvider>();

function register(provider: PaymentProvider) {
    providers.set(provider.code, provider);
}

const wechatProvider = WechatPayProvider.shared();
const mockProvider = new MockPayProvider();
register(wechatProvider);
register(mockProvider);

/** 按编码取渠道；未注册按 400 语义抛出 */
export function getPaymentProvider(code: string): PaymentProvider {
    const provider = providers.get(code);
    if (!provider) {
        throw createError({ statusCode: 400, statusMessage: `未知的支付渠道: ${code}` });
    }
    return provider;
}

/**
 * 请求方能否使用 mock 渠道。非生产环境按开关（见 MockPayProvider）；
 * 生产环境即使显式开启 MOCK_PAY_ENABLED 也只限管理员联调——mock-pay 会把订单直接置为已支付，
 * 对普通用户开放等于免费开通会员。
 */
export function canUseMockPay(role?: string | null): boolean {
    if (process.env.NODE_ENV !== 'production') return mockProvider.isConfigured();
    return process.env.MOCK_PAY_ENABLED === 'true' && role === 'admin';
}

/**
 * 列出对客户端可见的渠道（套餐页使用）。可用性以渠道自身的 isConfigured() 为准，
 * 前端不展示不可用渠道，避免下单才报「支付渠道未配置」。
 * 套餐页是公开接口：生产环境即使为管理员联调开启了 mock，也不对外暴露。
 */
export function listPaymentProviders(): { code: string; available: boolean }[] {
    const list = [
        { code: 'wechat', available: wechatProvider.isConfigured() },
        { code: 'mock', available: mockProvider.isConfigured() },
    ];
    return process.env.NODE_ENV === 'production' ? list.filter((item) => item.code !== 'mock') : list;
}

/** 自动选择支付渠道：微信优先，其次 mock（仅当请求方可使用），都不可用时返回 null */
export function resolvePaymentProviderCode(code = 'auto', role?: string | null): string | null {
    if (code !== 'auto') {
        if (code === 'mock' && !canUseMockPay(role)) return null;
        return getPaymentProvider(code).isConfigured() ? code : null;
    }
    const candidates = canUseMockPay(role) ? ['wechat', 'mock'] : ['wechat'];
    return candidates.find((c) => providers.get(c)?.isConfigured()) ?? null;
}
