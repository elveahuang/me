import crypto from 'node:crypto';
import type { ApiContext } from '../utils/api-context';
import { apiHandlers, type ApiStartHandlers } from '../utils/api-route';
import { auth } from '../utils/auth';
import { getClientIp } from '../utils/client-ip';
import { isAuthOriginAllowed } from '../utils/cors';
import { readEnv } from '../utils/env';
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

/**
 * 移动端自带的 OAuth nonce：回调时原样带回（`#state=`），App 据此确认这次回跳是自己发起的。
 * 没有它，任何人都能用自己的 token 拼出回跳地址发给受害者（登录 CSRF）。
 */
const CLIENT_STATE_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

function escapeHtml(text: string): string {
    return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function htmlPage(message: string) {
    return `<meta charset="utf-8"><body style="font-family:sans-serif;padding:40px;text-align:center;color:#333">${escapeHtml(message)}</body>`;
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

export function handleGetAuthWechat(c: ApiContext) {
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

    // 移动端 nonce 只对 client=mobile 开放，并限定字符集与长度后存进 state cookie，回调时带回
    const clientState = c.req.query('state') ?? '';
    if (clientState && (client !== 'mobile' || !CLIENT_STATE_PATTERN.test(clientState))) {
        throw createApiError({ statusCode: 400, statusMessage: '非法的 state' });
    }

    const state = crypto.randomBytes(16).toString('hex');
    const redirectUri = readEnv('WECHAT_OAUTH_REDIRECT_URL') ?? `${readEnv('BETTER_AUTH_URL') ?? 'http://localhost:3000'}/api/auth/wechat/callback`;
    const authorizeUrl = buildWechatAuthorizeUrl({ redirectUri, state });

    const secure = process.env.NODE_ENV === 'production' ? ' Secure;' : '';
    const bound = [state, encodeURIComponent(redirect), clientState].filter(Boolean).join('|');
    const stateCookie = `wechat_oauth_state=${bound}; Path=/; HttpOnly; SameSite=Lax;${secure} Max-Age=300`;

    c.header('set-cookie', stateCookie);
    return c.redirect(authorizeUrl, 302);
}

export async function handleGetAuthWechatCallback(c: ApiContext) {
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
        const [expectedState, rawRedirect, clientState = ''] = stateValue.split('|');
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
            // token 与 state 只放在 URL 片段里：片段不会随请求发往服务器，也不进服务端访问日志与 Referer
            const fragment = new URLSearchParams({ token: sessionToken, ...(clientState ? { state: clientState } : {}) }).toString();
            c.header('set-cookie', CLEAR_STATE_COOKIE);
            return c.redirect(`${target.url}${target.url.includes('#') ? '&' : '#'}${fragment}`, 302);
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
}

export function handleGetAuthWechatStatus(c: ApiContext) {
    if (c.req.query('client') === 'mobile') {
        const mobileBase = readEnv('MOBILE_APP_URL');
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
}
