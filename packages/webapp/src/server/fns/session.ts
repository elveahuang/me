import type { SessionUser } from '@commons/contract';
import { createServerFn } from '@tanstack/vue-start';
import { getRequestHeaders } from '@tanstack/vue-start/server';
import { parseCookieHeader } from '~/lib/cookies';
import { auth } from '../utils/auth';
import { getCurrentSystemSettings } from '../utils/system-settings';

export interface ServerSessionResult {
    user: SessionUser | null;
    error: boolean;
}

export interface ServerBootstrapResult {
    session: ServerSessionResult;
    settings: {
        siteTitle: string;
        defaultLocale: string;
        themeMode: string;
        themeBrand: string;
    };
    locale: 'zh-CN' | 'en-US';
    brand: string | null;
    colorMode: string | null;
    unread: number;
}

function isRejectedByAuth(error: unknown): boolean {
    const e = error as { statusCode?: number; status?: number; response?: { status?: number } };
    const status = e?.statusCode ?? e?.status ?? e?.response?.status;
    return status === 401 || status === 403;
}

async function readSession(headers: Headers): Promise<ServerSessionResult> {
    try {
        const session = await auth.api.getSession({ headers });
        if (!session?.user) return { user: null, error: false };
        const user = session.user as SessionUser & { banned?: boolean | null; banExpires?: Date | string | null };
        if (user.banned) {
            const expiresAt = user.banExpires ? new Date(user.banExpires).getTime() : null;
            if (expiresAt === null || Number.isNaN(expiresAt) || expiresAt > Date.now()) {
                return { user: null, error: false };
            }
        }
        return {
            user: {
                id: user.id,
                name: user.name,
                email: user.email,
                emailVerified: user.emailVerified,
                image: user.image,
                role: user.role,
                banned: user.banned,
            },
            error: false,
        };
    } catch (error) {
        return { user: null, error: !isRejectedByAuth(error) };
    }
}

export const getServerBootstrap = createServerFn({ method: 'GET' }).handler(async (): Promise<ServerBootstrapResult> => {
    const { ensureSystemSettingsLoaded } = await import('../bootstrap');
    await ensureSystemSettingsLoaded();
    const headers = getRequestHeaders();
    const cookies = parseCookieHeader(headers.get('cookie') ?? undefined);
    const settings = getCurrentSystemSettings();
    const locale: 'zh-CN' | 'en-US' =
        cookies.app_locale === 'en-US' ? 'en-US' : cookies.app_locale === 'zh-CN' ? 'zh-CN' : settings.defaultLocale === 'en-US' ? 'en-US' : 'zh-CN';
    const brand = cookies.ee_theme_brand ?? null;
    const colorMode = headers.get('x-me-color-mode') ?? null;
    const session = await readSession(headers);
    let unread = 0;
    if (session.user) {
        const { countUnreadNotifications } = await import('../utils/notify');
        unread = await countUnreadNotifications(session.user.id).catch(() => 0);
    }
    return {
        session,
        settings: {
            siteTitle: settings.siteTitle,
            defaultLocale: settings.defaultLocale,
            themeMode: settings.themeMode,
            themeBrand: settings.themeBrand,
        },
        locale,
        brand,
        colorMode,
        unread,
    };
});

export const getServerSession = createServerFn({ method: 'GET' }).handler(async (): Promise<ServerSessionResult> => {
    return readSession(getRequestHeaders());
});

export const getUnreadCount = createServerFn({ method: 'GET' }).handler(async (): Promise<number> => {
    const headers = getRequestHeaders();
    const session = await auth.api.getSession({ headers });
    if (!session?.user) return 0;
    const { countUnreadNotifications } = await import('../utils/notify');
    return countUnreadNotifications(session.user.id);
});
