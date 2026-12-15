import type { SessionUser } from '@commons/contract';
import { createAuthClient } from 'better-auth/vue';
import { $fetch } from '~/lib/http';

export const authClient = createAuthClient();

export type { SessionUser };

type SessionOutcome = { status: 'signed-in'; session: { user: SessionUser } } | { status: 'anonymous' } | { status: 'error' };

function isRejectedByAuth(error: unknown): boolean {
    const e = error as { statusCode?: number; status?: number; response?: { status?: number } };
    const status = e?.statusCode ?? e?.status ?? e?.response?.status;
    return status === 401 || status === 403;
}

export async function resolveSession(headers?: Record<string, string>): Promise<SessionOutcome> {
    try {
        const res = await $fetch<{ user?: SessionUser } | null>('/api/auth/get-session', headers ? { headers } : undefined);
        return res?.user ? { status: 'signed-in', session: res as { user: SessionUser } } : { status: 'anonymous' };
    } catch (error) {
        return isRejectedByAuth(error) ? { status: 'anonymous' } : { status: 'error' };
    }
}

export async function fetchSession(headers?: Record<string, string>): Promise<{ user: SessionUser } | null> {
    const outcome = await resolveSession(headers);
    return outcome.status === 'signed-in' ? outcome.session : null;
}

/** 服务端渲染请求上下文里取原始 cookie 头；客户端返回 undefined。 */
export function ssrCookieHeaders(): Record<string, string> | undefined {
    if (import.meta.env.SSR) {
        const getter = (globalThis as { __ME_SSR_HEADERS__?: () => Record<string, string> | undefined }).__ME_SSR_HEADERS__;
        return getter?.();
    }
    return undefined;
}
