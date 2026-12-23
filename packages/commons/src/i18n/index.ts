// ============================================================
// 双语共享语言工具（Web / Mobile 共用，零 DOM 依赖）
// ============================================================

export const APP_LOCALES = ['zh-CN', 'en-US'] as const;
export type AppLocale = (typeof APP_LOCALES)[number];
export const DEFAULT_LOCALE: AppLocale = 'zh-CN';
export const LOCALE_COOKIE_KEY = 'app_locale';
export const LOCALE_STORAGE_KEY = 'app_locale';

export function isAppLocale(value: unknown): value is AppLocale {
    return value === 'zh-CN' || value === 'en-US';
}

export function normalizeDefaultLocale(value: string | undefined | null): AppLocale {
    return isAppLocale(value) ? value : DEFAULT_LOCALE;
}

/** 从 Cookie 头字符串解析语言偏好；供 SSR 与客户端共用（不依赖 document） */
export function parseLocaleFromCookieHeader(header: string | null | undefined): AppLocale | null {
    if (!header) return null;
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index === -1) continue;
        if (part.slice(0, index).trim() !== LOCALE_COOKIE_KEY) continue;
        try {
            const value = decodeURIComponent(part.slice(index + 1).trim());
            if (isAppLocale(value)) return value;
        } catch {
            // 非法编码直接忽略
        }
    }
    return null;
}
