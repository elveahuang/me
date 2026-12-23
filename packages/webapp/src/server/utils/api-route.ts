import { ensureSettingsReadyCapped, resetSystemSettingsLoadState } from '../bootstrap';
import { withRequestId } from '../request-context';
import { ApiContext, type ApiMethod, type ApiRouteHandler, type ApiRouteHandlers } from './api-context';
import { isMutationOriginAllowed, preflightResponse, withCors } from './cors';
import { ApiError } from './errors';
import { errorLogFields, logApiRequest, logger } from './logger';

export type { ApiContext, ApiMethod, ApiRouteHandler, ApiRouteHandlers } from './api-context';
export { resetSystemSettingsLoadState };

export function apiNotFoundResponse(pathname: string): Response {
    return new Response(JSON.stringify({ statusCode: 404, statusMessage: `接口不存在: ${pathname}`, stack: [] }), {
        status: 404,
        headers: { 'content-type': 'application/json; charset=UTF-8' },
    });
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

    const err = error as { statusCode?: unknown; statusMessage?: unknown; message?: unknown; data?: unknown };
    const statusCode = typeof err?.statusCode === 'number' && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    const isExpectedHttpError = statusCode !== 500;
    const statusMessage = isExpectedHttpError && typeof err?.statusMessage === 'string' && err.statusMessage ? err.statusMessage : '服务器内部错误';

    if (!isExpectedHttpError) {
        logger.error('api.unhandled_error', errorLogFields(error));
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

export function errorResponse(error: unknown): Response {
    if (error instanceof Response) return error;
    const { statusCode, payload } = serializeError(error);
    return new Response(JSON.stringify(payload), {
        status: statusCode,
        headers: { 'content-type': 'application/json; charset=UTF-8' },
    });
}

function requestPathOf(request: Request): string {
    try {
        return new URL(request.url).pathname;
    } catch {
        return request.url;
    }
}

/** 在已匹配的 API 路由内执行 handler：统一加载系统设置、错误序列化、CORS 响应头、requestId 上下文与结构化访问日志。 */
export async function executeApiHandler(handler: ApiRouteHandler, request: Request, params: Record<string, string> = {}): Promise<Response> {
    if (request.method.toUpperCase() === 'OPTIONS') return preflightResponse(request);
    const startedAt = Date.now();
    const requestId = crypto.randomUUID();
    return withRequestId(requestId, async () => {
        await ensureSettingsReadyCapped();
        const c = new ApiContext(request, params);
        let response: Response;
        try {
            if (!isMutationOriginAllowed(request)) {
                throw new ApiError({ statusCode: 403, statusMessage: '请求来源不受信任' });
            }
            response = withCors(await handler(c), request);
        } catch (error) {
            response = withCors(errorResponse(error), request);
        }
        response.headers.set('x-request-id', requestId);
        logApiRequest({
            requestId,
            method: request.method.toUpperCase(),
            path: requestPathOf(request),
            status: response.status,
            durationMs: Date.now() - startedAt,
        });
        return response;
    });
}

export type ApiRouteContext = { request: Request; params?: Record<string, string> };

export type ApiStartHandler = (ctx: ApiRouteContext) => Response | Promise<Response>;

export interface ApiStartHandlers {
    GET?: ApiStartHandler;
    POST?: ApiStartHandler;
    PUT?: ApiStartHandler;
    PATCH?: ApiStartHandler;
    DELETE?: ApiStartHandler;
    OPTIONS?: ApiStartHandler;
    HEAD?: ApiStartHandler;
    ANY?: ApiStartHandler;
}

/**
 * 将文件路由中的方法处理器适配为 TanStack Start server route 的 handlers 对象。
 * 返回对象按 HTTP 方法匹配，OPTIONS 始终返回 CORS 预检结果，未声明方法返回统一 JSON 404。
 */
export function apiHandlers(handlers: ApiRouteHandlers): ApiStartHandlers {
    const wrapped: ApiStartHandlers = {};
    let hasAny = false;
    for (const [method, handler] of Object.entries(handlers)) {
        if (!handler) continue;
        if (method === 'ANY') hasAny = true;
        wrapped[method as ApiMethod] = (ctx) => executeApiHandler(handler, ctx.request, ctx.params ?? {});
    }
    wrapped.OPTIONS = (ctx) => Promise.resolve(preflightResponse(ctx.request));
    if (!hasAny) {
        wrapped.ANY = (ctx) => {
            const request = ctx.request;
            if (request.method.toUpperCase() === 'OPTIONS') return Promise.resolve(preflightResponse(request));
            const pathname = new URL(request.url).pathname;
            return Promise.resolve(withCors(apiNotFoundResponse(pathname), request));
        };
    }
    return wrapped;
}

/** 未匹配的 `/api/**` 兜底：统一 JSON 404，同时让 OPTIONS 走 CORS 预检。 */
export function apiNotFoundHandlers(): ApiStartHandlers {
    return apiHandlers({
        ANY: (c) => apiNotFoundResponse(new URL(c.req.url).pathname),
    });
}
