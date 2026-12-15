import { Link as TanStackLink, useRouterState, useRouter as useTanStackRouter } from '@tanstack/vue-router';
import { defineComponent, getCurrentInstance, h, reactive } from 'vue';

function parseQueryString(searchStr: string): Record<string, string | string[]> {
    const out: Record<string, string | string[]> = {};
    const raw = searchStr.startsWith('?') ? searchStr.slice(1) : searchStr;
    if (!raw) return out;
    const params = new URLSearchParams(raw);
    for (const [key, value] of params.entries()) {
        const existing = out[key];
        if (existing === undefined) out[key] = value;
        else if (Array.isArray(existing)) existing.push(value);
        else out[key] = [existing, value];
    }
    return out;
}

/** Nuxt `useRoute()` 兼容：返回当前 pathname/search/params 的响应式只读视图。 */
export function useRoute() {
    const router = useTanStackRouter({ warn: false }) as ReturnType<typeof useTanStackRouter> | null;
    const state = useRouterState({
        select: (s) => ({
            href: s.location.href,
            pathname: s.location.pathname,
            searchStr: s.location.searchStr,
            matches: s.matches,
        }),
    });
    return reactive({
        get path() {
            return state.value?.pathname ?? '/';
        },
        get fullPath() {
            return state.value?.href ?? '/';
        },
        get href() {
            return state.value?.href ?? '/';
        },
        get query() {
            return parseQueryString(state.value?.searchStr ?? '');
        },
        get params(): Record<string, string> {
            const matches = state.value?.matches ?? [];
            const merged: Record<string, string> = {};
            for (const match of matches) {
                const params = (match as { params?: Record<string, string> }).params;
                if (params) Object.assign(merged, params);
            }
            return merged;
        },
        get router() {
            return router;
        },
    });
}

export function navigateTo(to: string | { path?: string; query?: Record<string, unknown>; replace?: boolean }, options: { replace?: boolean } = {}) {
    const router = useTanStackRouter({ warn: false }) as ReturnType<typeof useTanStackRouter> | null;
    if (!router) return Promise.resolve();
    let href: string;
    let replace = options.replace;
    if (typeof to === 'string') {
        href = to;
    } else {
        const base = to.path ?? '/';
        const search = new URLSearchParams();
        for (const [key, value] of Object.entries(to.query ?? {})) {
            if (value === undefined || value === null) continue;
            if (Array.isArray(value)) {
                for (const item of value) search.append(key, String(item));
            } else {
                search.append(key, String(value));
            }
        }
        const qs = search.toString();
        href = qs ? `${base}?${qs}` : base;
        if (to.replace !== undefined) replace = to.replace;
    }
    return router.navigate({ href, replace });
}

/** Nuxt `useRouter()` 兼容：封装 push/replace/back 到 TanStack Router。 */
export function useRouter() {
    const router = useTanStackRouter({ warn: false }) as ReturnType<typeof useTanStackRouter> | null;
    return {
        push(to: string | { path?: string; query?: Record<string, unknown> }) {
            return navigateTo(to);
        },
        replace(to: string | { path?: string; query?: Record<string, unknown> }) {
            return navigateTo(to, { replace: true });
        },
        back() {
            if (typeof window !== 'undefined') window.history.back();
        },
        go(delta: number) {
            if (typeof window !== 'undefined') window.history.go(delta);
        },
        forward() {
            if (typeof window !== 'undefined') window.history.forward();
        },
        get currentRoute() {
            return useRoute();
        },
        get router() {
            return router;
        },
    };
}

/** Compatibility wrapper for legacy NuxtLink markup with `active-class` / `exact-active-class`. */
export const NuxtLink = defineComponent({
    name: 'NuxtLink',
    inheritAttrs: false,
    props: {
        to: { type: [String, Object], required: true },
        href: { type: String, default: undefined },
        activeClass: { type: String, default: undefined },
        exactActiveClass: { type: String, default: undefined },
    },
    setup(props, { attrs, slots }) {
        return () => {
            const activeClass = props.activeClass ?? props.exactActiveClass;
            const linkAttrs: Record<string, unknown> = { ...attrs };
            if (activeClass) {
                linkAttrs.activeProps = { class: activeClass };
                if (props.exactActiveClass && !props.activeClass) linkAttrs.activeOptions = { exact: true };
            }
            return h(
                TanStackLink,
                {
                    ...linkAttrs,
                    to: props.to as string,
                },
                slots,
            );
        };
    },
});

/**
 * 兼容旧页面里的 definePageMeta 调用。
 * 页面鉴权/布局已由 TanStack Start 的路由文件（beforeLoad / pathless layout）承担。
 */
export function definePageMeta(_meta: Record<string, unknown>): void {
    // no-op
}

export function useRouteParams() {
    return useRoute().params;
}

export function useCurrentInstance() {
    return getCurrentInstance();
}
