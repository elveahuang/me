import { logger } from './logger';

// ============================================================================
// CORS：显式白名单回显 Origin，支持 credentials；OPTIONS 预检直接 204
// ============================================================================
export const DEFAULT_ORIGINS = ['http://localhost:3000', 'http://localhost:4173', 'http://localhost:5173', 'capacitor://localhost', 'https://localhost'];
/** 仅开发环境追加的本机来源：生产环境带上这些等于把本地开发机加进白名单 */
const LOCAL_DEV_ORIGINS = DEFAULT_ORIGINS.filter((origin) => /^http:\/\/localhost:/.test(origin));

function normalizeOrigin(origin: string): string {
    return origin.trim().replace(/\/+$/, '');
}

/**
 * 由环境变量构建受信任来源白名单（CORS 与 Better Auth trustedOrigins 共用同一份）：
 * - 因接口需携带凭据，`CORS_ORIGINS` 中的 `*` 被忽略（仅标记 wildcardConfigured 供告警）；
 * - 去掉尾部斜杠，避免配置成 `https://app.example.com/` 时永远匹配不上浏览器 Origin；
 * - 生产环境只保留显式配置、BETTER_AUTH_URL 与原生壳来源（capacitor://localhost / https://localhost），
 *   不再默认放行 http://localhost 各端口——否则用户浏览器里任何本机页面都能带凭据跨域调接口。
 */
export function buildOriginAllowList(env: { CORS_ORIGINS?: string; BETTER_AUTH_URL?: string; NODE_ENV?: string } = process.env): {
    allowList: string[];
    wildcardConfigured: boolean;
} {
    const fromEnv = (env.CORS_ORIGINS ?? '').split(',').map(normalizeOrigin).filter(Boolean);
    const wildcardConfigured = fromEnv.includes('*');
    const base = env.BETTER_AUTH_URL ? [normalizeOrigin(env.BETTER_AUTH_URL)].filter(Boolean) : [];
    const isProduction = env.NODE_ENV === 'production';
    const defaults = isProduction ? DEFAULT_ORIGINS.filter((origin) => !LOCAL_DEV_ORIGINS.includes(origin)) : DEFAULT_ORIGINS;
    return {
        allowList: [...new Set([...fromEnv.filter((o) => o !== '*'), ...base, ...defaults])],
        wildcardConfigured,
    };
}

let corsCache: { fingerprint: string; config: { allowList: string[]; wildcardConfigured: boolean }; warned: boolean } | null = null;

function getCorsConfig() {
    const fingerprint = `${process.env.CORS_ORIGINS ?? ''}\0${process.env.BETTER_AUTH_URL ?? ''}\0${process.env.NODE_ENV ?? ''}`;
    if (corsCache?.fingerprint === fingerprint) return corsCache;
    corsCache = { fingerprint, config: buildOriginAllowList(process.env), warned: false };
    return corsCache;
}

/** 是否属于受信任来源（供认证路由对携带 Origin 的浏览器请求做同源/白名单校验） */
export function isAllowedOrigin(origin: string | undefined | null): boolean {
    if (!origin) return false;
    return getCorsConfig().config.allowList.includes(origin);
}

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * 写请求的来源校验（CSRF 纵深防御）：
 * - 安全方法直接放行；
 * - 携带 Bearer token 的移动端/原生请求放行（不依赖 Cookie）；
 * - 浏览器请求若带 Origin，必须命中受信任来源白名单；
 * - 无 Origin 时用 Sec-Fetch-Site 兜底：cross-site / same-site 一律拒绝，其余（同源导航、curl 等非浏览器）放行。
 */
export function isMutationOriginAllowed(request: Request): boolean {
    if (!WRITE_METHODS.has(request.method.toUpperCase())) return true;
    const authorization = request.headers.get('authorization');
    if (authorization && /^Bearer\s+/i.test(authorization)) return true;
    const origin = request.headers.get('origin');
    if (origin) return getCorsConfig().config.allowList.includes(origin);
    const site = request.headers.get('sec-fetch-site');
    if (site === 'cross-site' || site === 'same-site') return false;
    return true;
}

/** 认证类写请求的 Origin 校验（与全局写请求守卫共用同一规则） */
export function isAuthOriginAllowed(request: Request): boolean {
    return isMutationOriginAllowed(request);
}

export function applyCorsHeaders(headers: Headers, request: Request): void {
    const origin = request.headers.get('origin');
    const state = getCorsConfig();
    if (state.config.wildcardConfigured && !state.warned) {
        state.warned = true;
        logger.warn('cors.wildcard_ignored');
    }
    if (origin && state.config.allowList.includes(origin)) {
        headers.set('Access-Control-Allow-Origin', origin);
        headers.set('Access-Control-Allow-Credentials', 'true');
        headers.set('Access-Control-Allow-Methods', 'GET,POST,PATCH,PUT,DELETE,OPTIONS');
        headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
        headers.set('Access-Control-Expose-Headers', 'set-auth-token, x-conversation-id, x-request-id');
        headers.set('Access-Control-Max-Age', '600');
        // 响应同时取决于 Origin 与请求方法/头：预检缓存过期后换了 Origin 的请求也不能命中旧结果
        headers.set('Vary', appendVary(headers.get('vary'), 'Origin'));
    }
}

/** Vary 是逗号分隔列表：已有这个值就保留原样，不重复追加，也不覆盖上游写入的其他维度 */
function appendVary(existing: string | null, value: string): string {
    const parts = (existing ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    if (!parts.some((item) => item.toLowerCase() === value.toLowerCase())) parts.push(value);
    return parts.join(', ');
}

export function preflightResponse(request: Request): Response {
    const headers = new Headers();
    applyCorsHeaders(headers, request);
    return new Response(null, { status: 204, headers });
}

export function withCors(response: Response, request: Request): Response {
    const origin = request.headers.get('origin');
    if (!origin || !getCorsConfig().config.allowList.includes(origin)) return response;
    const headers = new Headers(response.headers);
    applyCorsHeaders(headers, request);
    return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
    });
}
