import { createError, isError, type EventHandler, type H3Event } from 'h3';
import { API_ROUTES } from './api-routes';
import { ensureSystemSettingsLoaded, runBootstrap } from './bootstrap';
import { installServerGlobals } from './request-context';
import { auth } from './utils/auth';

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

function applyCors(headers: Headers, request: Request) {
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

function withCors(response: Response, request: Request): Response {
    const headers = new Headers(response.headers);
    applyCors(headers, request);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

function preflightOrCors(request: Request): Response | null {
    const headers = new Headers();
    applyCors(headers, request);
    if (request.method.toUpperCase() === 'OPTIONS') {
        return new Response(null, { status: 204, headers });
    }
    return null;
}

// ============================================================================
// Better Auth：/api/auth/* 交给 auth.handler；/api/auth/wechat/* 是自建路由
// ============================================================================
const OWN_AUTH_PREFIXES = ['/api/auth/wechat'];

function isOwnAuthRoute(pathname: string): boolean {
    return OWN_AUTH_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

// ============================================================================
// 路由匹配
// ============================================================================
interface CompiledRoute {
    method: string;
    segments: string[];
    paramNames: string[];
    handler: EventHandler;
}

function compileRoute(path: string, method: string, handler: EventHandler): CompiledRoute {
    const segments = path.split('/').filter(Boolean);
    const paramNames: string[] = [];
    for (const seg of segments) {
        if (seg.startsWith(':')) paramNames.push(seg.slice(1));
    }
    return { method, segments, paramNames, handler };
}

function matchApiRoute(method: string, pathname: string): { handler: EventHandler; params: Record<string, string> } | null {
    const cleanPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    const pathSegments = cleanPath.split('/').filter(Boolean);
    const upper = method.toUpperCase();
    for (const entry of API_ROUTES) {
        if (entry.path.split('/').filter(Boolean).length !== pathSegments.length) continue;
        if (entry.method !== 'ALL' && entry.method !== upper) continue;
        const compiled = routeCache.get(entry) ?? compileRoute(entry.path, entry.method, entry.handler);
        routeCache.set(entry, compiled);
        const params: Record<string, string> = {};
        let matched = true;
        for (let i = 0; i < compiled.segments.length; i += 1) {
            const pattern = compiled.segments[i]!;
            const value = pathSegments[i]!;
            if (pattern.startsWith(':')) {
                try {
                    params[pattern.slice(1)] = decodeURIComponent(value);
                } catch {
                    params[pattern.slice(1)] = value;
                }
            } else if (pattern !== value) {
                matched = false;
                break;
            }
        }
        if (matched) return { handler: compiled.handler, params };
    }
    return null;
}

const routeCache = new WeakMap<(typeof API_ROUTES)[number], CompiledRoute>();

// ============================================================================
// 轻量 h3 事件适配（Web Request → H3Event，避免 node-mock-http 缓冲流响应）
// ============================================================================
function createWebH3Event(
    request: Request,
    params: Record<string, string>,
): H3Event & {
    _response?: Response;
    _captured: { status: number; statusText: string; headers: Headers; chunks: Uint8Array[] };
} {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    const captured = { status: 200, statusText: '', headers: new Headers(), chunks: [] as Uint8Array[] };

    const res = {
        statusCode: 200,
        statusMessage: '',
        headersSent: false,
        writableEnded: false,
        _headers: {} as Record<string, string | string[]>,
        setHeader(name: string, value: string | number | string[]) {
            res._headers[name.toLowerCase()] = value as string | string[];
            return res;
        },
        setHeaders(values: Record<string, string | string[]>) {
            for (const [k, v] of Object.entries(values)) res.setHeader(k, v);
            return res;
        },
        getHeader(name: string) {
            return res._headers[name.toLowerCase()];
        },
        getHeaders() {
            return res._headers;
        },
        getHeaderNames() {
            return Object.keys(res._headers);
        },
        hasHeader(name: string) {
            return name.toLowerCase() in res._headers;
        },
        removeHeader(name: string) {
            delete res._headers[name.toLowerCase()];
        },
        appendHeader(name: string, value: string | string[]) {
            const key = name.toLowerCase();
            const current = res._headers[key];
            if (current === undefined) res._headers[key] = value;
            else if (Array.isArray(current)) res._headers[key] = [...current, ...(Array.isArray(value) ? value : [value])];
            else res._headers[key] = [current, ...(Array.isArray(value) ? value : [value])];
            return res;
        },
        writeHead(code: number, messageOrHeaders?: string | Record<string, unknown>, maybeHeaders?: Record<string, unknown>) {
            res.statusCode = code;
            if (typeof messageOrHeaders === 'string') res.statusMessage = messageOrHeaders;
            const h = typeof messageOrHeaders === 'string' ? maybeHeaders : messageOrHeaders;
            if (h) for (const [k, v] of Object.entries(h)) res.setHeader(k, String(v));
            res.headersSent = true;
            return res;
        },
        write(chunk: string | Uint8Array) {
            if (res.writableEnded) return true;
            captured.chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
            return true;
        },
        end(chunk?: string | Uint8Array) {
            if (res.writableEnded) return res;
            if (chunk !== undefined) res.write(chunk);
            res.writableEnded = true;
            res.headersSent = true;
            return res;
        },
        setTimeout() {
            return res;
        },
        on() {
            return res;
        },
        once() {
            return res;
        },
        emit() {
            return false;
        },
        destroy() {
            res.writableEnded = true;
            return res;
        },
        flushHeaders() {},
    };

    const nodeReq = {
        method: request.method,
        url: url.pathname + url.search,
        originalUrl: url.pathname + url.search,
        headers: Object.fromEntries(headers.entries()),
        socket: { remoteAddress: '127.0.0.1' },
        on() {
            return nodeReq;
        },
        once() {
            return nodeReq;
        },
        destroy() {
            return nodeReq;
        },
    };

    const event = {
        __is_event__: true,
        node: { req: nodeReq, res },
        web: { request, url },
        context: { params: params as Record<string, any> },
        _method: request.method.toUpperCase(),
        _path: url.pathname + url.search,
        _headers: headers,
        _requestBody: request.body ?? undefined,
        get method() {
            return event._method;
        },
        get path() {
            return event._path;
        },
        get headers() {
            return event._headers;
        },
        get handled() {
            return res.writableEnded || res.headersSent;
        },
        respondWith(response: Response | Promise<Response>) {
            return Promise.resolve(response).then((r) => {
                event._response = r;
            });
        },
        toJSON() {
            return `[${event._method}] ${event._path}`;
        },
        _captured: captured,
    } as unknown as H3Event & { _response?: Response; _captured: typeof captured };

    return event;
}

function buildCapturedResponse(
    event: H3Event & { _response?: Response; _captured: { status: number; statusText: string; headers: Headers; chunks: Uint8Array[] } },
): Response {
    if (event._response) return event._response;
    const res = event.node.res as unknown as { statusCode: number; statusMessage: string; _headers: Record<string, string | string[]> };
    const headers = new Headers();
    for (const [key, value] of Object.entries(res._headers ?? {})) {
        if (Array.isArray(value)) {
            for (const v of value) headers.append(key, String(v));
        } else if (value !== undefined) {
            headers.set(key, String(value));
        }
    }
    const chunks = event._captured.chunks;
    const body = chunks.length ? (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks.map((c) => Buffer.from(c)))) : null;
    const status = res.statusCode || 200;
    return new Response(body as BodyInit | null, {
        status,
        statusText: res.statusMessage || undefined,
        headers,
    });
}

function jsonResponse(data: unknown, status: number, extraHeaders?: Record<string, string>): Response {
    const headers = new Headers({ 'content-type': 'application/json; charset=utf-8', ...(extraHeaders ?? {}) });
    return new Response(JSON.stringify(data), { status, headers });
}

function errorResponse(error: unknown): Response {
    if (isError(error)) {
        const status = (error as unknown as { statusCode?: number }).statusCode ?? 500;
        const statusMessage = (error as unknown as { statusMessage?: string }).statusMessage;
        const data = (error as unknown as { data?: unknown }).data;
        if (status >= 500) console.error('[api] 内部错误:', error);
        return jsonResponse({ statusCode: status, statusMessage, stack: [], data }, status);
    }
    console.error('[api] 未处理异常:', error);
    if (error instanceof Response) return error;
    return jsonResponse({ statusCode: 500, statusMessage: '服务器内部错误', stack: [] }, 500);
}

async function runHandler(handler: EventHandler, request: Request, params: Record<string, string>): Promise<Response> {
    const event = createWebH3Event(request, params);
    try {
        const value = await handler(event);
        if (value instanceof Response) return value;
        if (value === null) {
            return buildCapturedResponse(event);
        }
        if (value !== undefined) {
            if (value instanceof Error) throw createError(value);
            if (typeof value === 'object' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
                if (!event._captured.headers.has('content-type') && !event.node.res.getHeader('content-type') && !event.node.res.getHeader('Content-Type')) {
                    event.node.res.setHeader('content-type', 'application/json; charset=utf-8');
                }
                const body = typeof value === 'bigint' ? value.toString() : JSON.stringify(value);
                event.node.res.end(body);
            } else if (typeof value === 'string') {
                if (!event.node.res.getHeader('content-type') && !event.node.res.getHeader('Content-Type')) {
                    event.node.res.setHeader('content-type', 'text/html; charset=utf-8');
                }
                event.node.res.end(value);
            } else {
                throw createError({ statusCode: 500, statusMessage: `[h3] Cannot send ${typeof value} as response.` });
            }
        }
        return buildCapturedResponse(event);
    } catch (error) {
        if (error instanceof Response) return error;
        return errorResponse(error);
    }
}

// ============================================================================
// 对外入口
// ============================================================================
export async function handleApiRequest(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const pathname = url.pathname;

    // CORS 预检先处理
    const preflight = preflightOrCors(request);
    if (preflight) return preflight;

    await ensureSystemSettingsLoaded();

    // Better Auth 自建端点之外，全部 /api/auth/* 交给 Better Auth
    if (pathname.startsWith('/api/auth') && !isOwnAuthRoute(pathname)) {
        try {
            const res = await auth.handler(request);
            return withCors(res, request);
        } catch (error) {
            return withCors(errorResponse(error), request);
        }
    }

    const match = matchApiRoute(request.method, pathname);
    if (!match) {
        // 未匹配到的 /api/* 返回 h3 风格 404 JSON
        return withCors(jsonResponse({ statusCode: 404, statusMessage: `接口不存在: ${pathname}`, stack: [] }, 404), request);
    }

    const response = await runHandler(match.handler, request, match.params);
    return withCors(response, request);
}

export async function dispatchApiFromServer(request: Request): Promise<Response> {
    return handleApiRequest(request);
}
