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
    if (!url.startsWith('/')) return null;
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
