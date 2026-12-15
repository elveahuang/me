import type { H3Event } from 'h3';
import { createError } from 'h3';
import { auth } from './auth';
import { ADMIN_BODY_LIMIT_BYTES, readCappedBodyIntoH3Cache } from './request-body';

export async function requireUser(event: H3Event) {
    const session = await auth.api.getSession({ headers: event.headers });
    if (!session) {
        throw createError({ statusCode: 401, statusMessage: '请先登录' });
    }
    const user = session.user as { banned?: boolean | null; banExpires?: Date | string | null };
    if (user.banned) {
        const expiresAt = user.banExpires ? new Date(user.banExpires).getTime() : null;
        const stillBanned = expiresAt === null || Number.isNaN(expiresAt) || expiresAt > Date.now();
        if (stillBanned) {
            throw createError({ statusCode: 403, statusMessage: '账号已被封禁' });
        }
    }
    return session;
}

export async function requireAdmin(event: H3Event, options: { bodyLimitBytes?: number } = {}) {
    const session = await requireUser(event);
    if (session.user.role !== 'admin') {
        throw createError({ statusCode: 403, statusMessage: '没有权限执行该操作' });
    }
    const transferEncoding = event.headers.get('transfer-encoding');
    const contentLength = event.headers.get('content-length');
    const hasBody = transferEncoding !== null || Number(contentLength) > 0;
    if (hasBody) {
        await readCappedBodyIntoH3Cache(event, options.bodyLimitBytes ?? ADMIN_BODY_LIMIT_BYTES);
    }
    return session;
}
