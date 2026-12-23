import {
    APP_LOCALES,
    DEFAULT_LOCALE,
    LOCALE_COOKIE_KEY,
    LOCALE_STORAGE_KEY,
    isAppLocale,
    normalizeDefaultLocale,
    parseLocaleFromCookieHeader,
    type AppLocale,
} from '@commons/i18n';

export { APP_LOCALES, DEFAULT_LOCALE, isAppLocale, normalizeDefaultLocale, parseLocaleFromCookieHeader };
export type { AppLocale };

export interface AppSiteSettings {
    siteTitle: string;
    defaultLocale: string;
    themeMode: string;
    themeBrand: string;
}

export const DEFAULT_SITE_SETTINGS: AppSiteSettings = {
    siteTitle: 'ME',
    defaultLocale: DEFAULT_LOCALE,
    themeMode: 'system',
    themeBrand: 'purple',
};

function readStoredLocale(): string | null {
    try {
        return localStorage.getItem(LOCALE_STORAGE_KEY);
    } catch {
        return null;
    }
}

export function writeStoredLocale(value: AppLocale) {
    try {
        localStorage.setItem(LOCALE_STORAGE_KEY, value);
    } catch {
        // 写不进去不影响本会话，cookie 已同步
    }
}

export function writeLocaleCookie(value: AppLocale, maxAge = 60 * 60 * 24 * 365) {
    try {
        document.cookie = `${LOCALE_COOKIE_KEY}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Lax`;
    } catch {
        // ignore
    }
}

/** 浏览器端解析初始语言（SSR 已由服务端读取 cookie 后注入，这里只处理未同步的旧 localStorage 偏好）。 */
export function resolveClientLocale(serverLocale: AppLocale, cookieLocale?: string | null): AppLocale {
    if (isAppLocale(cookieLocale)) {
        if (readStoredLocale() !== cookieLocale) writeStoredLocale(cookieLocale);
        return cookieLocale;
    }
    const stored = readStoredLocale();
    if (isAppLocale(stored)) {
        writeLocaleCookie(stored);
        return stored;
    }
    return serverLocale;
}
