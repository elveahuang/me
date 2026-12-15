import type { SessionUser } from '@commons/contract';
import { ref, type Ref } from 'vue';
import { authClient } from '~/utils/auth-client';
import { DEFAULT_SITE_SETTINGS, normalizeDefaultLocale, type AppLocale, type AppSiteSettings } from './i18n';

export interface ClientBootstrap {
    session: { user: SessionUser } | null;
    settings: AppSiteSettings;
    locale: AppLocale;
    brand: string | null;
    colorMode: string | null;
    unread: number;
}

function readBootstrap(): ClientBootstrap {
    if (typeof window === 'undefined') {
        return { session: null, settings: { ...DEFAULT_SITE_SETTINGS }, locale: 'zh-CN', brand: null, colorMode: null, unread: 0 };
    }
    const raw = (window as unknown as { __ME_BOOTSTRAP__?: Partial<ClientBootstrap> }).__ME_BOOTSTRAP__;
    const settings = { ...DEFAULT_SITE_SETTINGS, ...(raw?.settings ?? {}) };
    const locale = raw?.locale === 'en-US' || raw?.locale === 'zh-CN' ? raw.locale : normalizeDefaultLocale(settings.defaultLocale);
    return {
        session: (raw?.session as { user: SessionUser } | null | undefined) ?? null,
        settings,
        locale,
        brand: raw?.brand ?? null,
        colorMode: raw?.colorMode ?? null,
        unread: typeof raw?.unread === 'number' ? raw.unread : 0,
    };
}

const boot = readBootstrap();

export const clientState = {
    session: ref<{ user: SessionUser } | null>(boot.session) as Ref<{ user: SessionUser } | null>,
    sessionPending: ref(false),
    unread: ref(boot.unread),
    settings: boot.settings,
    locale: boot.locale,
    brand: boot.brand,
    colorMode: boot.colorMode,
};

export async function reloadClientSession(): Promise<{ user: SessionUser } | null> {
    if (clientState.sessionPending.value) return clientState.session.value;
    clientState.sessionPending.value = true;
    try {
        const res = await authClient.getSession();
        const user = (res as { data?: { user?: SessionUser } | null } | null)?.data?.user ?? null;
        clientState.session.value = user ? ({ user } as { user: SessionUser }) : null;
    } catch {
        // keep last session on transient failure
    } finally {
        clientState.sessionPending.value = false;
    }
    return clientState.session.value;
}

export async function clientSignOut() {
    const { error } = await authClient.signOut();
    if (error) throw error;
    clientState.session.value = null;
}
