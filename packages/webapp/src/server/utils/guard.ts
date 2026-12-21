import type { ApiContext } from './api-context';
import { createApiError } from './errors';
import { ADMIN_BODY_LIMIT_BYTES, readCappedBodyBytes } from './request-body';
import { getRequestSession } from './session-cache';

/** 判断用户是否正处于有效封禁期（未设到期时间、时间非法或尚未到期均视为封禁中） */
export function isUserActivelyBanned(user: { banned?: boolean | null; banExpires?: Date | string | null } | null | undefined, now = Date.now()): boolean {
    if (!user?.banned) return false;
    const expiresAt = user.banExpires ? new Date(user.banExpires).getTime() : null;
    return expiresAt === null || Number.isNaN(expiresAt) || expiresAt > now;
}

export async function requireUser(c: ApiContext) {
    const session = await getRequestSession(c.req.raw.headers);
    if (!session) {
        throw createApiError({ statusCode: 401, statusMessage: '请先登录' });
    }
    if (isUserActivelyBanned(session.user as { banned?: boolean | null; banExpires?: Date | string | null })) {
        throw createApiError({ statusCode: 403, statusMessage: '账号已被封禁' });
    }
    return session;
}

export async function requireAdmin(c: ApiContext, options: { bodyLimitBytes?: number } = {}) {
    const session = await requireUser(c);
    if (session.user.role !== 'admin') {
        throw createApiError({ statusCode: 403, statusMessage: '没有权限执行该操作' });
    }
    const transferEncoding = c.req.header('transfer-encoding');
    const contentLength = c.req.header('content-length');
    const hasBody = Boolean(transferEncoding) || Number(contentLength) > 0 || (c.req.method !== 'GET' && c.req.method !== 'HEAD' && c.req.raw.body !== null);
    if (hasBody) {
        await readCappedBodyBytes(c, options.bodyLimitBytes ?? ADMIN_BODY_LIMIT_BYTES);
    }
    return session;
}
