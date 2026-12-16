import { apiRouteMap } from './api-registry';
import type { ApiMethod, ApiRouteHandler } from './utils/api-context';
import { apiNotFoundResponse, executeApiHandler } from './utils/api-route';
import { auth } from './utils/auth';
import { isAuthOriginAllowed, preflightResponse } from './utils/cors';
import { createApiError } from './utils/errors';

interface CompiledRoute {
    method: string;
    segments: Array<{ param?: string; value?: string }>;
    handler: ApiRouteHandler;
}

function compileRoutes(): CompiledRoute[] {
    const compiled: CompiledRoute[] = [];
    for (const [key, handler] of Object.entries(apiRouteMap)) {
        const sep = key.indexOf(' ');
        if (sep <= 0) continue;
        const method = key.slice(0, sep).toUpperCase();
        let path = key.slice(sep + 1);
        if (path.length > 1) path = path.replace(/\/+$/, '');
        const segments = path
            .split('/')
            .filter(Boolean)
            .map((segment) => (segment.startsWith(':') ? { param: segment.slice(1) } : { value: segment }));
        compiled.push({ method, segments, handler });
    }
    return compiled;
}

const compiledRoutes = compileRoutes();

function decodeParam(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function matchRoute(method: string, segments: string[]): { handler: ApiRouteHandler; params: Record<string, string> } | null {
    let best: { handler: ApiRouteHandler; params: Record<string, string>; staticCount: number } | null = null;
    for (const route of compiledRoutes) {
        if (route.method !== method && route.method !== 'ANY') continue;
        if (route.segments.length !== segments.length) continue;
        const params: Record<string, string> = {};
        let matched = true;
        let staticCount = 0;
        for (let i = 0; i < route.segments.length; i += 1) {
            const routeSegment = route.segments[i]!;
            const actual = segments[i]!;
            if (routeSegment.param !== undefined) {
                params[routeSegment.param] = decodeParam(actual);
                continue;
            }
            if (routeSegment.value !== actual) {
                matched = false;
                break;
            }
            staticCount += 1;
        }
        if (matched && (!best || staticCount > best.staticCount)) {
            best = { handler: route.handler, params, staticCount };
        }
    }
    return best ? { handler: best.handler, params: best.params } : null;
}

/** Better Auth 前缀端点（wechat 扩展路由优先由 apiRouteMap 命中）。 */
function isBetterAuthPath(pathname: string): boolean {
    return pathname === '/api/auth' || pathname.startsWith('/api/auth/');
}

/**
 * 进程内 API 分发器：按与 TanStack Start server routes 相同的 handler 表路由请求。
 * 用于 SSR `$fetch` / server function、集成测试，以及非 Start 运行环境的直接调用。
 */
export async function dispatchApiRequest(request: Request): Promise<Response> {
    if (request.method.toUpperCase() === 'OPTIONS') return preflightResponse(request);

    const url = new URL(request.url);
    let pathname = url.pathname;
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');
    const segments = pathname.split('/').filter(Boolean);
    const method = request.method.toUpperCase() as ApiMethod;

    const match = matchRoute(method, segments);
    if (match) return executeApiHandler(match.handler, request, match.params);

    if (isBetterAuthPath(pathname)) {
        return executeApiHandler(
            async (c) => {
                const method = c.req.method.toUpperCase();
                if ((method === 'POST' || method === 'PUT' || method === 'PATCH' || method === 'DELETE') && !isAuthOriginAllowed(c.req.raw)) {
                    throw createApiError({ statusCode: 403, statusMessage: '请求来源不受信任' });
                }
                return auth.handler(c.req.raw);
            },
            request,
            {},
        );
    }

    return executeApiHandler(async () => apiNotFoundResponse(pathname), request, {});
}

export const apiDispatcher = {
    fetch: (request: Request): Promise<Response> => dispatchApiRequest(request),
};
