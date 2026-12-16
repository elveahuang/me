import type { SessionUser } from '@commons/contract';
import { computed, inject, provide, ref, type InjectionKey, type Ref } from 'vue';
import { getServerSession } from '~/server/fns/session';
import { authClient } from '~/utils/auth-client';
import { $fetch } from './http';
import { DEFAULT_SITE_SETTINGS, isAppLocale, type AppLocale, type AppSiteSettings } from './i18n';

export interface AppBootstrapData {
    session: { user: SessionUser } | null;
    settings: AppSiteSettings;
    locale: AppLocale;
    brand: string | null;
    colorMode: string | null;
    unread?: number;
}

export interface AppState {
    unread: Ref<number>;
    session: Ref<{ user: SessionUser } | null>;
    sessionPending: Ref<boolean>;
    sessionLoaded: boolean;
    siteSettings: AppSiteSettings;
    initialLocale: AppLocale;
    initialBrand: string | null;
}

const APP_STATE_KEY: InjectionKey<AppState> = Symbol('me.app-state');

const fallbackState: AppState = {
    unread: ref(0),
    session: ref(null),
    sessionPending: ref(false),
    sessionLoaded: false,
    siteSettings: { ...DEFAULT_SITE_SETTINGS },
    initialLocale: 'zh-CN',
    initialBrand: null,
};

export function createAppState(boot: Partial<AppBootstrapData> = {}): AppState {
    const settings = { ...DEFAULT_SITE_SETTINGS, ...(boot.settings ?? {}) };
    const locale: AppLocale = isAppLocale(boot.locale) ? boot.locale : settings.defaultLocale === 'en-US' ? 'en-US' : 'zh-CN';
    return {
        unread: ref(boot.unread ?? 0),
        session: ref(boot.session ?? null),
        sessionPending: ref(false),
        sessionLoaded: true,
        siteSettings: settings,
        initialLocale: locale,
        initialBrand: boot.brand ?? null,
    };
}

export function provideAppState(state: AppState) {
    provide(APP_STATE_KEY, state);
}

/**
 * SSR 阶段取不到注入时绝不返回共享可写 fallbackState（跨请求状态泄漏风险）；
 * 仅客户端兜底返回只读默认值，服务端直接抛错暴露调用点问题。
 */
export function useAppState(): AppState {
    const state = inject(APP_STATE_KEY, null);
    if (state) return state;
    if (typeof window === 'undefined') {
        throw new Error('useAppState() 必须在 SSR 请求组件树内的 provideAppState() 之后调用');
    }
    return fallbackState;
}

function isRejectedByAuth(error: unknown): boolean {
    const e = error as { statusCode?: number; status?: number; response?: { status?: number } };
    const status = e?.statusCode ?? e?.status ?? e?.response?.status;
    return status === 401 || status === 403;
}

/**
 * 会话探测：只有 401/403 判定为匿名；网络抖动/5xx 保留上一次会话，不误判登出。
 * SSR 阶段直接调用服务端函数读取当前请求会话，避免在服务端用相对 URL 发起回环 HTTP 请求。
 */
export async function resolveClientSession(): Promise<{ status: 'signed-in'; session: { user: SessionUser } } | { status: 'anonymous' } | { status: 'error' }> {
    if (typeof window === 'undefined') {
        try {
            const res = await getServerSession();
            if (res.error) return { status: 'error' };
            return res.user ? { status: 'signed-in', session: { user: res.user } } : { status: 'anonymous' };
        } catch {
            return { status: 'error' };
        }
    }
    try {
        const res = await $fetch<{ user?: SessionUser } | null>('/api/auth/get-session');
        return res?.user ? { status: 'signed-in', session: res as { user: SessionUser } } : { status: 'anonymous' };
    } catch (error) {
        return isRejectedByAuth(error) ? { status: 'anonymous' } : { status: 'error' };
    }
}

/** Nuxt `useState(key, init)` 的兼容实现：同一应用状态实例内按 key 复用 ref。 */
const stateKeys = new WeakMap<AppState, Map<string, Ref<unknown>>>();

export function useState<T>(key: string, init: () => T): Ref<T> {
    const appState = useAppState();
    let map = stateKeys.get(appState);
    if (!map) {
        map = new Map();
        stateKeys.set(appState, map);
    }
    let refValue = map.get(key) as Ref<T> | undefined;
    if (!refValue) {
        refValue = ref(init()) as Ref<T>;
        map.set(key, refValue);
    }
    return refValue;
}

export function useSiteSettings(): AppSiteSettings {
    return useAppState().siteSettings;
}

export function useSession() {
    const state = useAppState();

    async function load(force = false) {
        if (!force && state.sessionLoaded) return state.session.value;
        if (state.sessionPending.value) return state.session.value;
        state.sessionPending.value = true;
        try {
            const outcome = await resolveClientSession();
            if (outcome.status === 'error') return state.session.value;
            state.session.value = outcome.status === 'signed-in' ? outcome.session : null;
            state.sessionLoaded = true;
        } finally {
            state.sessionPending.value = false;
        }
        return state.session.value;
    }

    async function signOut() {
        const { error } = await authClient.signOut();
        if (error) throw error;
        state.session.value = null;
        state.sessionLoaded = true;
    }

    return {
        session: state.session,
        pending: state.sessionPending,
        load,
        signOut,
        isAdmin: computed(() => state.session.value?.user?.role === 'admin'),
    };
}
