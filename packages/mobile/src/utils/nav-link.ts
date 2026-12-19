import type { Router } from 'vue-router';

/**
 * 站内路径的形状校验：必须以单个「/」开头。
 * `//host` 是协议相对地址，`/\host` 会被浏览器归一成 `//host`，两者都不是站内路径——
 * 服务端只校验「/」开头，原样交给 router 或 apiUrl 就会把请求带到别的站点。
 */
function isSiteRelativePath(url: string): boolean {
    return url.startsWith('/') && !url.startsWith('//') && !url.startsWith('/\\');
}

/**
 * 把服务端下发的站内链接（通知 / 宣传栏 `linkUrl`）映射到移动端路由。
 *
 * 服务端只做「/」开头的站内路径白名单校验，链接文案通常按 Web 路由书写（/pricing、/profile/orders）。
 * 移动端是 Ionic 应用，路由结构不同（标签页 /tabs/*、独立页 /orders 等），
 * 直接 router.push 会落到不存在的页面；这里集中做一次映射，未知站内路径回落首页。
 * 非站内地址返回 null，由调用方交给系统浏览器打开。
 */
export function resolveMobileInternalPath(raw: string | null | undefined): string | null {
    const url = (raw ?? '').trim();
    if (!isSiteRelativePath(url)) return null;
    const [pathPart] = url.split(/[?#]/);
    const path = pathPart || '/';

    if (path === '/' || path === '/chat') return '/tabs/home';
    if (path === '/pricing') return '/tabs/membership';
    if (path === '/profile' || path === '/profile/') return '/tabs/me';
    if (path === '/profile/notifications' || path === '/notifications') return '/notifications';
    if (path === '/profile/orders' || path === '/orders') return '/orders';
    if (path.startsWith('/profile/')) return '/tabs/me';
    if (path === '/attachments') return '/attachments';
    if (path === '/news' || path.startsWith('/news/')) return url;
    if (path.startsWith('/chat/') || path.startsWith('/tabs/')) return url;
    return '/tabs/home';
}

/**
 * 外链白名单：只放行 http(s)，其余一律返回 null。
 *
 * `javascript:` / `data:` / `file:` 等协议，以及 `//host` 协议相对地址（协议由当前页面决定，
 * 原生壳下会落到 capacitor://）都不能交给 window.open 或 href。
 * 站内相对路径按当前 origin 解析：浏览器下得到 http(s) 地址可正常打开，原生壳下解析为 capacitor:// 同样被拒绝。
 */
export function safeExternalUrl(raw: string | null | undefined): string | null {
    const url = (raw ?? '').trim();
    if (!url || url.startsWith('//') || url.startsWith('/\\')) return null;
    let parsed: URL;
    try {
        parsed = new URL(url, window.location.href);
    } catch {
        return null;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href;
}

/** 模板里 `<a :href>` 的取值：站内路径给映射后的路由，外链给通过白名单的绝对地址，其余返回 undefined（不渲染 href） */
export function safeLinkHref(raw: string | null | undefined): string | undefined {
    return resolveMobileInternalPath(raw) ?? safeExternalUrl(raw) ?? undefined;
}

/**
 * 统一的链接跳转出口：站内路径走应用内路由，http(s) 外链交给系统浏览器，其它协议静默忽略。
 *
 * 原生壳里 target=_blank 的新窗口要么解析到 capacitor://localhost（404）要么跳出 App，
 * 所以外链一律 `window.open(url, '_blank', 'noopener')`，跳转动作只收口在这里，视图不再各自判断。
 */
export function openLinkSafely(router: Router, raw: string | null | undefined): void {
    const internal = resolveMobileInternalPath(raw);
    if (internal) {
        void router.push(internal);
        return;
    }
    const external = safeExternalUrl(raw);
    if (external) window.open(external, '_blank', 'noopener');
}

/** 登录后回跳只认这些移动端路由：/login、/register、/wechat-callback 自身不在其中，避免回跳在认证页之间打转 */
const MOBILE_REDIRECT_ROUTES = [
    /^\/tabs\/(home|membership|me)$/,
    /^\/chat\/[^/\\]+$/,
    /^\/news$/,
    /^\/news\/[^/\\]+$/,
    /^\/notifications$/,
    /^\/attachments$/,
    /^\/orders$/,
];

/**
 * 认证页 `?redirect=` 的白名单：只接受以单个「/」开头的站内路径，且必须落在已知移动端路由上。
 * 其余（外部地址、协议相对地址、认证页自身、未知路径）一律返回 null，调用方回落 /home。
 */
export function resolveMobileRedirectPath(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const url = raw.trim();
    if (!isSiteRelativePath(url)) return null;
    // 空白与控制字符可能被浏览器在解析时丢弃或截断（如「/news\t/x」），不做候选
    if (/[\s\u0000-\u001f\u007f]/.test(url)) return null;
    const internal = resolveMobileInternalPath(url);
    if (!internal) return null;
    const [path] = internal.split(/[?#]/);
    if (!MOBILE_REDIRECT_ROUTES.some((pattern) => pattern.test(path))) return null;
    return internal;
}
