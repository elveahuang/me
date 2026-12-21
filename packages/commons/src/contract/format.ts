import type { BulletinRecord } from './types';

// ============================================================
// 徽章语义、体积、日期、宣传栏时间窗与错误归一化
// ============================================================

/**
 * tone / 通知级别 → 徽章语义样式类。两端 JrBadge 与个人中心消息徽章共用，
 * 未知值回退 neutral，避免各组件再复制一份同名映射。
 */
export const BADGE_TONE: Record<string, string> = {
    info: 'app-bg-info-soft app-text-info',
    success: 'app-bg-success-soft app-text-success',
    warning: 'app-bg-warning-soft app-text-warning',
    danger: 'app-bg-danger-soft app-text-danger',
    neutral: 'app-bg-surface-3 app-text-muted',
};

export function badgeTone(tone: string | null | undefined): string {
    return BADGE_TONE[tone ?? 'neutral'] ?? 'app-bg-surface-3 app-text-muted';
}

/** 字节数转可读体积（1.5 KB / 2.3 MB） */
export function formatBytes(size: number | null | undefined): string {
    const value = Math.max(0, Number(size) || 0);
    const units = ['B', 'KB', 'MB', 'GB'];
    const digits = [0, 1, 1, 2];
    let index = 0;
    let scaled = value;
    // 进档判据必须看「当前档位四舍五入后的展示值」而不是原始字节数：1048570 按原始值比较会停在 KB 档，
    // toFixed(1) 之后输出 1024.0 KB——KB 档没有 1024.0 这个值，且它与 1048576 字节的 1.0 MB 只差 6 字节。
    // 附件总大小来自 SQL SUM()，落在任意整数上，这类边界值必然会出现。
    while (index < units.length - 1 && Number(scaled.toFixed(digits[index])) >= 1024) {
        scaled /= 1024;
        index += 1;
    }
    return `${scaled.toFixed(digits[index])} ${units[index]}`;
}

/**
 * 展示用时区固定为北京时间，与计费日界（UTC+8）和 `server/utils/system-prompt.ts` 注入的时间同一口径。
 * 跟着主机时区有两个后果：容器默认 UTC 时，订单/会员到期时间整体早 8 小时（跨日还错一天）；
 * SSR 打出的字符串也与水合时浏览器所在时区不一致，同一时刻在首屏 HTML 和控制台里各说一套。
 */
const DISPLAY_TIME_ZONE = 'Asia/Shanghai';

/** 日期展示（两端一致） */
export function formatDate(iso: string | null | undefined, locale = 'zh-CN'): string {
    if (!iso) return '-';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toLocaleDateString(locale, { timeZone: DISPLAY_TIME_ZONE });
}

/** 日期 + 24 小时制时间展示（两端一致） */
export function formatDateTime(iso: string | null | undefined, locale = 'zh-CN'): string {
    if (!iso) return '-';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toLocaleString(locale, { hour12: false, timeZone: DISPLAY_TIME_ZONE });
}

/** 纯时刻展示（24 小时 HH:mm，两端一致）：同一天内的列表时间戳，日期冗余时用 */
export function formatTime(iso: string | null | undefined, locale = 'zh-CN'): string {
    if (!iso) return '-';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '-';
    return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: DISPLAY_TIME_ZONE });
}

/** 相对时间文案（分钟/小时/天），超过 7 天回退日期 */
export function formatRelativeTime(iso: string | null | undefined, locale = 'zh-CN'): string {
    if (!iso) return '-';
    const time = new Date(iso).getTime();
    if (Number.isNaN(time)) return '-';
    const diff = Date.now() - time;
    const minute = 60 * 1000;
    const hour = 60 * minute;
    const day = 24 * hour;
    if (diff < minute) return locale === 'zh-CN' ? '刚刚' : 'Just now';
    if (diff < hour) return locale === 'zh-CN' ? `${Math.floor(diff / minute)} 分钟前` : `${Math.floor(diff / minute)} min ago`;
    if (diff < day) return locale === 'zh-CN' ? `${Math.floor(diff / hour)} 小时前` : `${Math.floor(diff / hour)} h ago`;
    if (diff < 7 * day) return locale === 'zh-CN' ? `${Math.floor(diff / day)} 天前` : `${Math.floor(diff / day)} d ago`;
    return formatDate(iso, locale);
}

/** 判断宣传栏当前是否在投放时间窗内（两端与管理端共用） */
export function isBulletinActive(bulletin: Pick<BulletinRecord, 'enabled' | 'startsAt' | 'endsAt'>, now = Date.now()): boolean {
    if (!bulletin.enabled) return false;
    if (bulletin.startsAt && new Date(bulletin.startsAt).getTime() > now) return false;
    if (bulletin.endsAt && new Date(bulletin.endsAt).getTime() < now) return false;
    return true;
}

/** 投放时间窗的覆盖范围描述，管理端列表展示用 */
export function bulletinWindowText(startsAt: string | null, endsAt: string | null, locale = 'zh-CN'): string {
    if (!startsAt && !endsAt) return locale === 'zh-CN' ? '长期有效' : 'Always on';
    return `${startsAt ? formatDate(startsAt, locale) : '—'} ~ ${endsAt ? formatDate(endsAt, locale) : '—'}`;
}

/**
 * `<input type="date">` 的日期字符串转投放时间窗边界。
 *
 * 关键点：结束日期必须覆盖「当天最后一刻」而不是当天 00:00。
 * 直接 `new Date('2026-09-20').toISOString()` 得到的是 00:00 UTC（北京时间 08:00），
 * 会让运营选了 9/20 的活动在 9/20 当天上午就提前下线。
 *
 * @param mode 'start' 取当天 00:00:00.000，'end' 取当天 23:59:59.999（均为本地时区）
 */
export function dateInputToBoundary(value: string | null | undefined, mode: 'start' | 'end'): Date | null {
    if (!value) return null;
    const [year, month, day] = value.split('-').map((part) => Number(part));
    if (!year || !month || !day) return null;
    const date = mode === 'start' ? new Date(year, month - 1, day, 0, 0, 0, 0) : new Date(year, month - 1, day, 23, 59, 59, 999);
    return Number.isNaN(date.getTime()) ? null : date;
}

/** ISO 时间戳转 `<input type="date">` 需要的 YYYY-MM-DD（按本地时区，避免跨时区错一天） */
export function isoToDateInput(iso: string | null | undefined): string {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '';
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

/** extractApiError 的可选文案覆盖：由调用方按当前语言传入，未传时保留中文兜底 */
export interface ApiErrorLabels {
    /** status===401 且服务端未给文案时的展示 */
    unauthorized?: string;
    /** status===402 且服务端未给文案时的展示 */
    quotaExceeded?: string;
    /** status===429 且服务端未给文案时的展示 */
    rateLimited?: string;
}

/**
 * 读取「整个 JSON 响应体被塞进 message」的错误文案。
 * 返回 undefined 表示不是 JSON；返回空串表示是 JSON 但没有可读文案。
 */
function readJsonMessage(message: string): string | undefined {
    if (!message.startsWith('{') || !message.endsWith('}')) return undefined;
    try {
        const payload = JSON.parse(message) as { statusMessage?: unknown; message?: unknown };
        const value = payload.statusMessage ?? payload.message;
        return typeof value === 'string' ? value.trim() : '';
    } catch {
        return undefined;
    }
}

/** 从 $fetch / fetch / Error 中提取可展示的错误文案 */
export function extractApiError(error: unknown, fallback = '操作失败，请稍后重试', labels: ApiErrorLabels = {}): string {
    if (!error) return fallback;
    const err = error as {
        data?: { statusMessage?: string; message?: string };
        statusMessage?: string;
        message?: string;
        status?: number;
        statusCode?: number;
    };
    const fromData = err.data?.statusMessage || err.data?.message;
    if (fromData) return fromData;
    if (err.statusMessage) return err.statusMessage;
    const status = err.status ?? err.statusCode;
    const message = typeof err.message === 'string' ? err.message.trim() : '';
    /**
     * 部分 SDK（如 AI SDK 的 Chat transport）会把整个 JSON 响应体塞进 message，
     * 直接返回会把服务端字段甚至堆栈暴露给用户，这里再解析一层。
     */
    const fromJson = readJsonMessage(message);
    if (fromJson) return fromJson;
    if (message && fromJson === undefined && !/^\d{3}$/.test(message)) {
        return status && !message.includes(String(status)) ? `${message}（${status}）` : message;
    }
    if (status === 401) return labels.unauthorized ?? '登录状态已失效，请重新登录';
    if (status === 402) return labels.quotaExceeded ?? '今日额度已用完，升级会员可获得更多额度';
    if (status === 429) return labels.rateLimited ?? '操作过于频繁，请稍后再试';
    return status ? `${fallback}（${status}）` : fallback;
}

/** 判断错误是否为「配额用尽」（402） */
export function isQuotaError(error: unknown): boolean {
    const err = error as { status?: number; statusCode?: number; data?: { statusCode?: number }; message?: string } | null;
    if (!err) return false;
    const status = err.status ?? err.statusCode ?? err.data?.statusCode;
    if (status === 402) return true;
    const text = String(err.message ?? '');
    // 只认独立出现的 402：`includes('402')` 会把耗时、端口号等数字串误判成配额错误
    return /(?<!\d)402(?!\d)/.test(text) || text.includes('配额') || text.includes('额度');
}
