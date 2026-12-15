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

export function applyCorsHeaders(headers: Headers, request: Request): void {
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
