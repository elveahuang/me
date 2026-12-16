import crypto from 'node:crypto';
import type { ApiRouteMap } from '../utils/api-context';
import { apiHandlers, type ApiStartHandlers } from '../utils/api-route';
import { auth } from '../utils/auth';
import { getClientIp } from '../utils/client-ip';
import { isAuthOriginAllowed } from '../utils/cors';
import { createApiError } from '../utils/errors';
import { errorLogFields, logger } from '../utils/logger';
import {
    buildWechatAuthorizeUrl,
    createWechatSession,
    exchangeWechatCode,
    fetchWechatUserInfo,
    isWechatInBrowser,
    isWechatOAuthConfigured,
    resolveWechatRedirect,
    sessionCookie,
    upsertWechatUser,
} from '../utils/wechat';

const CLEAR_STATE_COOKIE = 'wechat_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0';

function htmlPage(message: string) {
    return `<meta charset="utf-8"><body style="font-family:sans-serif;padding:40px;text-align:center;color:#333">${message}</body>`;
}

/**
 * Better Auth 通配入口处理器；/api/auth/wechat* 由更具体的静态 server route 优先命中。
 * 写请求带 Origin 时先校验白名单（移动端/原生壳无 Origin 直接放行），在禁用 better-auth 全局
 * Origin 校验后补回浏览器跨站 CSRF 防线。
 */
export const betterAuthHandlers: ApiStartHandlers = apiHandlers({
    ANY: async (c) => {
        const method = c.req.method.toUpperCase();
        if ((method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') && !isAuthOriginAllowed(c.req.raw)) {
            throw createApiError({ statusCode: 403, statusMessage: '请求来源不受信任' });
        }
        return auth.handler(c.req.raw);
    },
});

export const wechatAuthRoutes: ApiRouteMap = {
    'GET /api/auth/wechat': (c) => {
        if (!isWechatOAuthConfigured()) {
            throw createApiError({ statusCode: 501, statusMessage: '微信登录未配置' });
        }

        const client = c.req.query('client') ?? '';
        if (client !== 'mobile' && !isWechatInBrowser(c.req.header('user-agent') ?? '')) {
            throw createApiError({ statusCode: 400, statusMessage: '请在微信中打开页面后再使用微信登录' });
        }

        const redirectParam = c.req.query('redirect') ?? null;
        const target = resolveWechatRedirect(redirectParam);
        if (!target) {
            throw createApiError({ statusCode: 400, statusMessage: '非法的回跳地址' });
        }
        const redirect = target.kind === 'mobile' ? target.url : target.path;

        const state = crypto.randomBytes(16).toString('hex');
        const redirectUri = process.env.WECHAT_OAUTH_REDIRECT_URL ?? `${process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'}/api/auth/wechat/callback`;
        const authorizeUrl = buildWechatAuthorizeUrl({ redirectUri, state });

        const secure = process.env.NODE_ENV === 'production' ? ' Secure;' : '';
        const stateCookie = `wechat_oauth_state=${state}|${encodeURIComponent(redirect)}; Path=/; HttpOnly; SameSite=Lax;${secure} Max-Age=300`;

        c.header('set-cookie', stateCookie);
        return c.redirect(authorizeUrl, 302);
    },
    'GET /api/auth/wechat/callback': async (c) => {
        try {
            const code = c.req.query('code') || null;
            const state = c.req.query('state') || null;
            if (!code) throw createApiError({ statusCode: 400, statusMessage: '缺少授权码' });
            if (!state) throw createApiError({ statusCode: 400, statusMessage: '缺少 state' });

            const cookieHeader = c.req.header('cookie') ?? '';
            const cookieState = cookieHeader
                .split(';')
                .map((item) => item.trim())
                .find((item) => item.startsWith('wechat_oauth_state='));
            if (!cookieState) {
                throw createApiError({ statusCode: 400, statusMessage: '授权状态过期，请重新发起登录' });
            }

            const stateValue = cookieState.split('=').slice(1).join('=');
            const [expectedState, rawRedirect] = stateValue.split('|');
            if (state !== expectedState) {
                throw createApiError({ statusCode: 400, statusMessage: '授权状态校验失败' });
            }
            const redirect = decodeURIComponent(rawRedirect ?? '/chat');

            const token = await exchangeWechatCode(code);
            const profile = await fetchWechatUserInfo(token.access_token, token.openid);
            const userId = await upsertWechatUser(token.openid, {
                nickname: profile.nickname,
                headimgurl: profile.headimgurl,
            });

            const { token: sessionToken } = await createWechatSession({
                userId,
                userAgent: c.req.header('user-agent'),
                ip: getClientIp(c),
            });

            const target = resolveWechatRedirect(redirect);
            if (!target) {
                c.header('set-cookie', CLEAR_STATE_COOKIE);
                return c.html(htmlPage('非法的回跳地址'), 400);
            }

            if (target.kind === 'mobile') {
                const sep = target.url.includes('#') ? '' : '#';
                c.header('set-cookie', CLEAR_STATE_COOKIE);
                return c.redirect(`${target.url}${sep}token=${sessionToken}`, 302);
            }

            const cookieVal = await sessionCookie(sessionToken);
            c.header('set-cookie', cookieVal, { append: true });
            c.header('set-cookie', CLEAR_STATE_COOKIE, { append: true });
            return c.redirect(target.path, 302);
        } catch (e: unknown) {
            c.header('set-cookie', CLEAR_STATE_COOKIE);
            const err = e as { statusCode?: number; statusMessage?: string };
            const isExpected = typeof err?.statusCode === 'number' && typeof err?.statusMessage === 'string';
            if (!isExpected) logger.error('wechat.oauth_callback_failed', errorLogFields(e));
            return c.html(
                htmlPage(isExpected ? err.statusMessage! : '微信登录失败，请稍后重试'),
                (isExpected ? err.statusCode : 500) as 400 | 401 | 403 | 404 | 500 | 501 | 502,
            );
        }
    },
    'GET /api/auth/wechat/status': (c) => {
        if (c.req.query('client') === 'mobile') {
            const mobileBase = process.env.MOBILE_APP_URL;
            let redirectUrl: string | null = null;
            if (mobileBase) {
                try {
                    redirectUrl = new URL('wechat-callback', mobileBase).toString();
                } catch {
                    redirectUrl = null;
                }
            }
            return c.json({ enabled: isWechatOAuthConfigured() && Boolean(redirectUrl), redirectUrl });
        }
        return c.json({ enabled: isWechatOAuthConfigured() });
    },
};
