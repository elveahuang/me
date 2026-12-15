import { createI18n, type I18n } from 'vue-i18n';
import enUS from '~/locales/en-US';
import zhCN from '~/locales/zh-CN';

export type AppLocale = 'zh-CN' | 'en-US';

export interface AppSiteSettings {
    siteTitle: string;
    defaultLocale: string;
    themeMode: string;
    themeBrand: string;
}

export const DEFAULT_SITE_SETTINGS: AppSiteSettings = {
    siteTitle: 'ME',
    defaultLocale: 'zh-CN',
    themeMode: 'system',
    themeBrand: 'green',
};

export function isAppLocale(value: unknown): value is AppLocale {
    return value === 'zh-CN' || value === 'en-US';
}

export function normalizeDefaultLocale(value: string | undefined): AppLocale {
    return isAppLocale(value) ? value : 'zh-CN';
}

function readStoredLocale(): string | null {
    try {
        return localStorage.getItem('app_locale');
    } catch {
        return null;
    }
}

export function writeStoredLocale(value: AppLocale) {
    try {
        localStorage.setItem('app_locale', value);
    } catch {
        // 写不进去不影响本会话，cookie 已同步
    }
}

export function writeLocaleCookie(value: AppLocale, maxAge = 60 * 60 * 24 * 365) {
    try {
        document.cookie = `app_locale=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Lax`;
    } catch {
        // ignore
    }
}

export function createAppI18n(initialLocale: AppLocale): I18n {
    return createI18n({
        legacy: false,
        globalInjection: true,
        locale: initialLocale,
        fallbackLocale: 'zh-CN',
        messages: {
            'zh-CN': zhCN,
            'en-US': enUS,
        },
    });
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
