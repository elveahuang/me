// ============================================================
// 会员 / 计费契约
// ============================================================

export type BillingPeriod = 'monthly' | 'yearly';
export type OrderStatus = 'pending' | 'paid' | 'closed' | 'refunded';

/**
 * 订单状态 → 徽章语义样式类。Web/mobile 共用同一套 app-* 语义色类名，
 * 收敛到此处避免四个页面各写一份且对 refunded 处理不一致。
 */
export const ORDER_STATUS_TONE: Record<string, string> = {
    paid: 'app-bg-success-soft app-text-success',
    pending: 'app-bg-warning-soft app-text-warning',
    closed: 'app-bg-surface-3 app-text-muted',
    refunded: 'app-bg-info-soft app-text-info',
};

/** 订单状态 → i18n 文案键；各端 locales 的 billing 下需提供同名键 */
export const ORDER_STATUS_LABEL_KEY: Record<string, string> = {
    paid: 'billing.statusPaid',
    pending: 'billing.statusPending',
    closed: 'billing.statusClosed',
    refunded: 'billing.statusRefunded',
};

export function orderStatusTone(status: string): string {
    return ORDER_STATUS_TONE[status] ?? 'app-bg-surface-3 app-text-muted';
}

/** 返回文案键而非译文，交给调用方的 t() 渲染，避免契约层持有 i18n 实例 */
export function orderStatusLabelKey(status: string): string {
    return ORDER_STATUS_LABEL_KEY[status] ?? 'billing.statusClosed';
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

export interface PaymentProviderInfo {
    code: string;
    available: boolean;
}

export interface PlansResponse {
    plans: Plan[];
    providers: PaymentProviderInfo[];
}

export interface MembershipStatus {
    /** 当前生效套餐（无付费会员时为 free 档或 null） */
    plan: Plan | null;
    expiresAt: string | null;
    /** 每日配额，null 表示不限量 */
    chatQuotaPerDay: number | null;
    usedToday: number;
}

export type PaymentMode = 'qrcode' | 'jsapi' | 'redirect' | 'mock';

export interface JsapiParams {
    appId: string;
    timeStamp: string;
    nonceStr: string;
    package: string;
    signType: string;
    paySign: string;
}

/** POST /api/billing/orders 的响应 */
export interface CreateOrderResponse {
    orderNo: string;
    status: OrderStatus;
    provider: string;
    mode: PaymentMode;
    payUrl?: string;
    jsapiParams?: JsapiParams;
    amountCents: number;
    planCode: string;
    period: BillingPeriod;
}

export interface OrderRecord {
    id: string;
    orderNo: string;
    planId?: string;
    planCode: string;
    period: BillingPeriod;
    amountCents: number;
    status: OrderStatus;
    provider: string;
    providerTradeNo?: string | null;
    payInfo?: Record<string, unknown> | null;
    paidAt: string | null;
    closedAt?: string | null;
    refundNo?: string | null;
    refundReason?: string | null;
    refundedAt?: string | null;
    createdAt: string;
    updatedAt?: string;
}

export interface OrdersResponse {
    orders: OrderRecord[];
}

/**
 * 年付相对月付（× 12）的折扣百分比，整数，例如 20 表示 -20%。
 * 仅在两档价格都有效且年付确实更便宜时返回，否则返回 null（该套餐不该出现折扣角标）；
 * 折扣必须由真实价格算出，不要在页面里写死 "-20%" 这类常量。
 */
export function yearlyDiscountPercent(plan: Plan): number | null {
    const monthly = plan.monthlyPriceCents;
    const yearly = plan.yearlyPriceCents;
    if (monthly === null || monthly === undefined || monthly <= 0) return null;
    if (yearly === null || yearly === undefined || yearly <= 0) return null;
    const fullYearPrice = monthly * 12;
    if (yearly >= fullYearPrice) return null;
    return Math.round((1 - yearly / fullYearPrice) * 100);
}

/** 套餐中最高的年付折扣，用于周期切换器上的角标；所有套餐都没有年付折扣时返回 null */
export function bestYearlyDiscountPercent(plans: Plan[]): number | null {
    let best: number | null = null;
    for (const plan of plans) {
        const percent = yearlyDiscountPercent(plan);
        if (percent !== null && percent > 0 && (best === null || percent > best)) best = percent;
    }
    return best;
}

/**
 * 该套餐是否为当前生效的付费套餐。
 *
 * 付费会员有到期时间，允许在到期前续费（服务端 activateMembership 会顺延到期时间），
 * 所以按钮应显示「续费」并可点击；free 档没有到期时间，永远只是展示态。
 */
export function isActivePaidPlan(plan: Plan, membership: Pick<MembershipStatus, 'plan' | 'expiresAt'> | null | undefined): boolean {
    if (!membership?.expiresAt) return false;
    return plan.code === membership.plan?.code;
}

/** 分转元，保留 2 位；null/undefined 视为 0 */
export function formatYuan(cents: number | null | undefined): string {
    if (cents === null || cents === undefined || Number.isNaN(cents)) return '0.00';
    return (cents / 100).toFixed(2);
}

/** 配额使用率（0-100），不限量返回 0 */
export function quotaUsedPercent(used: number | null | undefined, quota: number | null | undefined): number {
    if (!quota || quota <= 0) return 0;
    const safeUsed = Math.max(0, used ?? 0);
    return Math.min(100, Math.round((safeUsed / quota) * 100));
}
