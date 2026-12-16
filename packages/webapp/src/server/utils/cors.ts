import { logger } from './logger';

// ============================================================================
// CORS：显式白名单回显 Origin，支持 credentials；OPTIONS 预检直接 204
// ============================================================================
export const DEFAULT_ORIGINS = ['http://localhost:3000', 'http://localhost:4173', 'http://localhost:5173', 'capacitor://localhost', 'https://localhost'];
let wildcardWarned = false;

function normalizeOrigin(origin: string): string {
    return origin.trim().replace(/\/+$/, '');
}

/**
 * 由环境变量构建受信任来源白名单（CORS 与 Better Auth trustedOrigins 共用同一份）：
 * - 因接口需携带凭据，`CORS_ORIGINS` 中的 `*` 被忽略（仅标记 wildcardConfigured 供告警）；
 * - 去掉尾部斜杠，避免配置成 `https://app.example.com/` 时永远匹配不上浏览器 Origin。
 */
export function buildOriginAllowList(env: { CORS_ORIGINS?: string; BETTER_AUTH_URL?: string } = process.env): {
    allowList: string[];
    wildcardConfigured: boolean;
} {
    const fromEnv = (env.CORS_ORIGINS ?? '').split(',').map(normalizeOrigin).filter(Boolean);
    const wildcardConfigured = fromEnv.includes('*');
    const base = env.BETTER_AUTH_URL ? [normalizeOrigin(env.BETTER_AUTH_URL)].filter(Boolean) : [];
    return {
        allowList: [...new Set([...fromEnv.filter((o) => o !== '*'), ...base, ...DEFAULT_ORIGINS])],
        wildcardConfigured,
    };
}

const CORS = buildOriginAllowList();

/** 是否属于受信任来源（供认证路由对携带 Origin 的浏览器请求做同源/白名单校验） */
export function isAllowedOrigin(origin: string | undefined | null): boolean {
    if (!origin) return false;
    return CORS.allowList.includes(origin);
}

/** 认证类写请求的 Origin 校验：无 Origin（移动端/非浏览器）放行；有 Origin 必须命中白名单 */
export function isAuthOriginAllowed(request: Request): boolean {
    const origin = request.headers.get('origin');
    if (!origin) return true;
    return CORS.allowList.includes(origin);
}

export function applyCorsHeaders(headers: Headers, request: Request): void {
    const origin = request.headers.get('origin');
    if (CORS.wildcardConfigured && !wildcardWarned) {
        wildcardWarned = true;
        logger.warn('cors.wildcard_ignored');
    }
    if (origin && CORS.allowList.includes(origin)) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Credentials', 'true');
        headers.set('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
        headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
        headers.set('Access-Control-Expose-Headers', 'set-auth-token, x-conversation-id, x-request-id');
        headers.set('Vary', 'Origin');
    }
}

export function preflightResponse(request: Request): Response {
    const headers = new Headers();
    applyCorsHeaders(headers, request);
    return new Response(null, { status: 204, headers });
}

export function withCors(response: Response, request: Request): Response {
    const origin = request.headers.get('origin');
    if (!origin || !CORS.allowList.includes(origin)) return response;
    const headers = new Headers(response.headers);
    applyCorsHeaders(headers, request);
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}
