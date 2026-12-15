import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { ensureSystemSettingsLoaded, runBootstrap } from './bootstrap';
import { installServerGlobals } from './request-context';
import { adminRouter } from './routes/admin';
import { attachmentsRouter } from './routes/attachments';
import { wechatAuthRouter } from './routes/auth';
import { billingRouter, payNotifyRouter } from './routes/billing';
import { chatRouter } from './routes/chat';
import { conversationsRouter } from './routes/conversations';
import { publicRouter } from './routes/public';
import { auth } from './utils/auth';
import { ApiError } from './utils/errors';

runBootstrap();
installServerGlobals();

// ============================================================================
// CORS：显式白名单回显 Origin，支持 credentials；OPTIONS 预检直接 204
// ============================================================================
const DEFAULT_ORIGINS = ['http://localhost:3000', 'http://localhost:4173', 'http://localhost:5173', 'capacitor://localhost', 'https://localhost'];
let wildcardWarned = false;

function resolveCorsAllowList(): { allowList: string[]; wildcardConfigured: boolean } {
    const fromEnv = (process.env.CORS_ORIGINS ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    const wildcardConfigured = fromEnv.includes('*');
    const base = process.env.BETTER_AUTH_URL ? [process.env.BETTER_AUTH_URL.replace(/\/+$/, '')] : [];
    return { allowList: [...new Set([...fromEnv.filter((o) => o !== '*'), ...base, ...DEFAULT_ORIGINS])], wildcardConfigured };
}

const CORS = resolveCorsAllowList();

function applyCorsHeaders(headers: Headers, request: Request) {
    const origin = request.headers.get('origin');
    if (CORS.wildcardConfigured && !wildcardWarned) {
        wildcardWarned = true;
        console.warn('[cors] CORS_ORIGINS 含 `*`；因接口需携带凭据，通配符已被忽略，请改为显式白名单');
    }
    if (origin && CORS.allowList.includes(origin)) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Credentials', 'true');
        headers.set('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
        headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
        headers.set('Access-Control-Expose-Headers', 'set-auth-token, x-conversation-id');
        headers.set('Vary', 'Origin');
    }
}

function serializeError(error: unknown): { statusCode: number; payload: Record<string, unknown> } {
    if (error instanceof ApiError) {
        return {
            statusCode: error.statusCode,
            payload: {
                statusCode: error.statusCode,
                statusMessage: error.statusMessage,
                stack: [],
                ...(error.data !== undefined ? { data: error.data } : {}),
            },
        };
    }

    if (error instanceof HTTPException) {
        return {
            statusCode: error.status,
            payload: {
                statusCode: error.status,
                statusMessage: error.message || '请求失败',
                stack: [],
            },
        };
    }

    const err = error as { statusCode?: unknown; statusMessage?: unknown; message?: unknown; data?: unknown };
    const statusCode = typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    const isExpectedHttpError = statusCode !== 500;
    const statusMessage = isExpectedHttpError && typeof err?.statusMessage === 'string' && err.statusMessage ? err.statusMessage : '服务器内部错误';

    if (!isExpectedHttpError) {
        console.error('[api] unhandled error:', error);
    }

    return {
        statusCode,
        payload: {
            statusCode,
            statusMessage,
            stack: [],
            ...(isExpectedHttpError && err?.data !== undefined ? { data: err.data } : {}),
        },
    };
}

export const app = new Hono()
    // 统一 CORS 预检与响应头追加
    .use('*', async (c, next) => {
        if (c.req.method.toUpperCase() === 'OPTIONS') {
            const headers = new Headers();
            applyCorsHeaders(headers, c.req.raw);
            return new Response(null, { status: 204, headers });
        }
        await ensureSystemSettingsLoaded();
        await next();
        const origin = c.req.header('origin');
        if (origin && CORS.allowList.includes(origin)) {
            const headers = new Headers(c.res.headers);
            applyCorsHeaders(headers, c.req.raw);
            c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers });
        }
    })
    // Better Auth 自建扩展路由必须在 Better Auth 通配入口之前挂载
    .route('/api/auth/wechat', wechatAuthRouter)
    .all('/api/auth', (c) => auth.handler(c.req.raw))
    .all('/api/auth/*', (c) => auth.handler(c.req.raw))
    .route('/api', publicRouter)
    .route('/api', chatRouter)
    .route('/api/conversations', conversationsRouter)
    .route('/api/attachments', attachmentsRouter)
    .route('/api/billing', billingRouter)
    .route('/api/pay', payNotifyRouter)
    .route('/api/admin', adminRouter)
    .onError((error, c) => {
        if (error instanceof Response) {
            return error;
        }
        const { statusCode, payload } = serializeError(error);
        return c.json(payload, statusCode as ContentfulStatusCode);
    })
    .notFound((c) => {
        const pathname = new URL(c.req.url).pathname;
        return c.json({ statusCode: 404, statusMessage: `接口不存在: ${pathname}`, stack: [] }, 404);
    });

export async function handleApiRequest(request: Request): Promise<Response> {
    return app.fetch(request);
}

export async function dispatchApiFromServer(request: Request): Promise<Response> {
    return handleApiRequest(request);
}
