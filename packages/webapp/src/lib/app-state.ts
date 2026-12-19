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

/** 会话探测的结论：只有明确的 401/403 才算匿名，网络抖动 / 5xx 归为 error */
export type SessionOutcome = { status: 'signed-in'; session: { user: SessionUser } } | { status: 'anonymous' } | { status: 'error' };

/**
 * 会话探测的去重与缓存槽，挂在 AppState 实例上（不用模块级变量）。
 * SSR 每个请求各建一个实例，缓存不会跨请求串用。
 */
export interface SessionProbeSlot {
    /** 进行中的探测：并发调用共享同一个 Promise */
    inflight: Promise<SessionOutcome> | null;
    /** 最近一次「已登录」的结论与写入时间；匿名与出错不缓存 */
    cached: { at: number; outcome: SessionOutcome } | null;
    /** 失效代数：invalidate 之后仍在途的旧探测回来，不得把切换前的结论写进缓存 */
    generation: number;
}

/** 「已登录」结论的复用窗口：TTL 内路由守卫不再逐次导航打一次 get-session */
export const SESSION_PROBE_TTL_MS = 60_000;

export interface AppState {
    unread: Ref<number>;
    session: Ref<{ user: SessionUser } | null>;
    sessionPending: Ref<boolean>;
    sessionLoaded: boolean;
    siteSettings: AppSiteSettings;
    initialLocale: AppLocale;
    initialBrand: string | null;
    sessionProbe: SessionProbeSlot;
}

const APP_STATE_KEY: InjectionKey<AppState> = Symbol('me.app-state');

function createProbeSlot(): SessionProbeSlot {
    return { inflight: null, cached: null, generation: 0 };
}

const fallbackState: AppState = {
    unread: ref(0),
    session: ref(null),
    sessionPending: ref(false),
    sessionLoaded: false,
    siteSettings: { ...DEFAULT_SITE_SETTINGS },
    initialLocale: 'zh-CN',
    initialBrand: null,
    sessionProbe: createProbeSlot(),
};

/**
 * 客户端当前的应用状态实例。
 *
 * 路由守卫（beforeLoad）在组件 setup 之外执行，inject() 取不到 provideAppState 给的实例。若这时退回
 * fallbackState，探测缓存就会分裂成守卫一份、组件一份：去重不完整，invalidateSessionCache() 也清不到
 * 守卫那一份——登出后 60 秒内守卫仍可能沿用「已登录」的旧结论放行。所以客户端在 createAppState 时登记实例。
 * 只在浏览器环境读写：SSR 下恒为 null，每个请求仍只用自己的实例，不存在跨请求状态。
 */
let clientAppState: AppState | null = null;

export function createAppState(boot: Partial<AppBootstrapData> = {}): AppState {
    const settings = { ...DEFAULT_SITE_SETTINGS, ...(boot.settings ?? {}) };
    const locale: AppLocale = isAppLocale(boot.locale) ? boot.locale : settings.defaultLocale === 'en-US' ? 'en-US' : 'zh-CN';
    const state: AppState = {
        unread: ref(boot.unread ?? 0),
        session: ref(boot.session ?? null),
        sessionPending: ref(false),
        sessionLoaded: true,
        siteSettings: settings,
        initialLocale: locale,
        initialBrand: boot.brand ?? null,
        sessionProbe: createProbeSlot(),
    };
    if (typeof window !== 'undefined') {
        clientAppState = state;
        /**
         * SSR 首屏已经注入了登录态：把它当作探测缓存的初值，客户端首次导航的守卫不必再探测一次。
         * 只有明确的用户才算数——bootstrap 为 null 既可能是匿名，也可能是服务端探测出错，那种情况交给守卫现探。
         */
        const user = boot.session?.user;
        if (user) state.sessionProbe.cached = { at: Date.now(), outcome: { status: 'signed-in', session: { user } } };
    }
    return state;
}

export function provideAppState(state: AppState) {
    provide(APP_STATE_KEY, state);
}

/**
 * SSR 阶段取不到注入时绝不返回共享可写 fallbackState（跨请求状态泄漏风险）；
 * 仅客户端兜底返回登记的实例或只读默认值，服务端直接抛错暴露调用点问题。
 */
export function useAppState(): AppState {
    const state = inject(APP_STATE_KEY, null);
    if (state) return state;
    if (typeof window === 'undefined') {
        throw new Error('useAppState() 必须在 SSR 请求组件树内的 provideAppState() 之后调用');
    }
    return clientAppState ?? fallbackState;
}

function isRejectedByAuth(error: unknown): boolean {
    const e = error as { statusCode?: number; status?: number; response?: { status?: number } };
    const status = e?.statusCode ?? e?.status ?? e?.response?.status;
    return status === 401 || status === 403;
}

async function probeClientSession(): Promise<SessionOutcome> {
    try {
        const res = await $fetch<{ user?: SessionUser } | null>('/api/auth/get-session');
        return res?.user ? { status: 'signed-in', session: res as { user: SessionUser } } : { status: 'anonymous' };
    } catch (error) {
        return isRejectedByAuth(error) ? { status: 'anonymous' } : { status: 'error' };
    }
}

/**
 * 让会话探测缓存失效：登录、登出这类会话切换点必须调用。
 *
 * 登出后若还留着「已登录」的旧结论，60 秒内访问受保护路由的守卫会直接放行；
 * 登录后同理，换账号时上一个账号的结论不能被新会话沿用。同时递增代数，
 * 让切换前就已经在途的探测回来后写不进缓存。
 */
export function invalidateSessionCache(): void {
    if (typeof window === 'undefined') return;
    const slot = useAppState().sessionProbe;
    slot.generation += 1;
    slot.inflight = null;
    slot.cached = null;
}

/**
 * 会话探测：只有 401/403 判定为匿名；网络抖动/5xx 保留上一次会话，不误判登出。
 * SSR 阶段直接调用服务端函数读取当前请求会话，避免在服务端用相对 URL 发起回环 HTTP 请求。
 *
 * 客户端每次导航的守卫都会调用它，所以做两层收口：进行中的探测被并发调用共享；
 * 「已登录」的结论在 TTL 内复用。匿名不缓存——未登录用户随时可能刚在别处登录，守卫必须每次现探才能及时放行；
 * 出错也不缓存，否则一次网络抖动会让守卫在 TTL 内反复拿到 error。
 * `force` 为真时跳过缓存与在途请求，重新探测（登录 / 注册成功后的强制同步）。
 */
export async function resolveClientSession(force = false): Promise<SessionOutcome> {
    if (typeof window === 'undefined') {
        try {
            const res = await getServerSession();
            if (res.error) return { status: 'error' };
            return res.user ? { status: 'signed-in', session: { user: res.user } } : { status: 'anonymous' };
        } catch {
            return { status: 'error' };
        }
    }
    if (force) invalidateSessionCache();
    const slot = useAppState().sessionProbe;
    const cached = slot.cached;
    if (cached && Date.now() - cached.at < SESSION_PROBE_TTL_MS) return cached.outcome;
    if (slot.inflight) return slot.inflight;
    const generation = slot.generation;
    const probe = probeClientSession()
        .then((outcome) => {
            if (outcome.status === 'signed-in' && generation === slot.generation) slot.cached = { at: Date.now(), outcome };
            return outcome;
        })
        .finally(() => {
            // 被失效或被 force 取代的那一次不复位 inflight，否则会清掉新发起的探测
            if (generation === slot.generation) slot.inflight = null;
        });
    slot.inflight = probe;
    return probe;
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
            const outcome = await resolveClientSession(force);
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
        // 探测缓存里可能还留着「已登录」的结论，不清的话 TTL 内受保护路由的守卫会沿旧结论放行
        invalidateSessionCache();
    }

    return {
        session: state.session,
        pending: state.sessionPending,
        load,
        signOut,
        isAdmin: computed(() => state.session.value?.user?.role === 'admin'),
    };
}
