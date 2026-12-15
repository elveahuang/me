import { onScopeDispose, unref, watchEffect } from 'vue';

/**
 * 轻量 `useHead` / `useSeoMeta` 兼容：客户端响应式更新 document.title 与 meta 标签。
 * 路由级 SEO 信息由各路由文件的 `head()` 在 SSR 阶段输出。
 */
function ensureMeta(selector: { name?: string; property?: string }): HTMLMetaElement {
    const attr = selector.name ? 'name' : 'property';
    const value = selector.name ?? selector.property ?? '';
    let el = document.head.querySelector<HTMLMetaElement>(`meta[${attr}="${CSS.escape(value)}"]`);
    if (!el) {
        el = document.createElement('meta');
        el.setAttribute(attr, value);
        document.head.appendChild(el);
    }
    return el;
}

type MaybeGetter<T> = T | (() => T);

export function useHead(input: MaybeGetter<{ title?: string | (() => string); htmlAttrs?: Record<string, unknown> }>) {
    if (typeof document === 'undefined') return;
    const stop = watchEffect(() => {
        const raw = typeof input === 'function' ? input() : input;
        const resolved = raw ? { ...raw, title: typeof raw.title === 'function' ? raw.title() : raw.title } : undefined;
        if (resolved?.title) {
            document.title = resolved.title;
        }
        if (resolved?.htmlAttrs) {
            for (const [key, value] of Object.entries(resolved.htmlAttrs)) {
                if (value === undefined || value === null) continue;
                if (key === 'lang') document.documentElement.lang = String(value);
                else document.documentElement.setAttribute(key, String(value));
            }
        }
    });
    onScopeDispose(stop);
}

export function useSeoMeta(meta: Record<string, unknown>) {
    if (typeof document === 'undefined') return;
    const stop = watchEffect(() => {
        for (const [key, rawValue] of Object.entries(meta)) {
            const value = typeof rawValue === 'function' ? (rawValue as () => unknown)() : unref(rawValue as never);
            if (value === undefined || value === null) continue;
            if (key === 'title') {
                document.title = String(value);
                continue;
            }
            const property = key.startsWith('og') || key.startsWith('twitter') ? 'property' : 'name';
            const attrName = property === 'property' ? camelToKebab(key) : key;
            const el = ensureMeta(property === 'property' ? { property: attrName } : { name: attrName });
            el.setAttribute('content', String(value));
        }
    });
    onScopeDispose(stop);
}

function camelToKebab(key: string): string {
    return key.replace(/([A-Z])/g, '-$1').toLowerCase();
}
