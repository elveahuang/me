import { betterAuthHandlers } from './services/auth';
import { apiNotFoundResponse, executeApiHandler, type ApiStartHandler, type ApiStartHandlers } from './utils/api-route';
import { preflightResponse } from './utils/cors';

export interface ApiRouteDiscoveryEntry {
    path: string;
    handlers: ApiStartHandlers;
}

interface ApiRouteModule {
    Route?: {
        options?: {
            server?: {
                handlers?: ApiStartHandlers;
            };
        };
    };
}

interface CompiledRoute {
    segments: Array<{ param?: string; value?: string }>;
    handlers: ApiStartHandlers;
}

/** 兜底与 Better Auth 通配入口不参与自动发现（/api/auth/wechat* 等具体路由仍参与）。 */
const IGNORED_API_ROUTES = new Set(['index', '$', 'auth', 'auth/$']);

function normalizeRouteKey(key: string): string {
    return key.replace(/^.*?routes\/api\//, '').replace(/\.ts$/, '');
}

function routePathFromKey(rel: string): string {
    return `/api/${rel}`;
}

/**
 * Vite/生产构建环境：编译期通过 import.meta.glob 收集 src/routes/api/** 下的所有文件路由模块，
 * 运行时直接读取 `Route.options.server.handlers`。tsx 等 Node 环境没有 import.meta.glob，
 * 调用会抛错，由下方文件系统扫描兜底。
 */
function discoverRoutesFromViteGlob(): ApiRouteDiscoveryEntry[] | null {
    try {
        const modules = import.meta.glob('../routes/api/**/*.ts', { eager: true }) as Record<string, ApiRouteModule>;
        const entries: ApiRouteDiscoveryEntry[] = [];
        for (const [key, module] of Object.entries(modules)) {
            const rel = normalizeRouteKey(key);
            if (IGNORED_API_ROUTES.has(rel)) continue;
            const handlers = module.Route?.options?.server?.handlers;
            if (handlers) entries.push({ path: routePathFromKey(rel), handlers });
        }
        return entries;
    } catch {
        return null;
    }
}

/** tsx / 冒烟测试环境：扫描 src/routes/api 目录后按需动态导入每个路由文件。 */
async function discoverRoutesFromFileSystem(): Promise<ApiRouteDiscoveryEntry[]> {
    const [{ readdirSync, statSync }, { join, relative, sep }, { fileURLToPath, pathToFileURL }] = await Promise.all([
        import('node:fs'),
        import('node:path'),
        import('node:url'),
    ]);
    const routesDir = fileURLToPath(new URL('../routes/api', import.meta.url));
    const files: Array<{ full: string; rel: string }> = [];

    const walk = (dir: string) => {
        for (const entry of readdirSync(dir)) {
            const full = join(dir, entry);
            if (statSync(full).isDirectory()) {
                walk(full);
            } else if (entry.endsWith('.ts')) {
                files.push({ full, rel: relative(routesDir, full).split(sep).join('/').replace(/\.ts$/, '') });
            }
        }
    };
    walk(routesDir);

    files.sort((a, b) => a.rel.localeCompare(b.rel));
    const entries: ApiRouteDiscoveryEntry[] = [];
    for (const file of files) {
        if (IGNORED_API_ROUTES.has(file.rel)) continue;
        const module = (await import(pathToFileURL(file.full).href)) as ApiRouteModule;
        const handlers = module.Route?.options?.server?.handlers;
        if (handlers) entries.push({ path: routePathFromKey(file.rel), handlers });
    }
    return entries;
}

let discoveredRoutesPromise: Promise<ApiRouteDiscoveryEntry[]> | null = null;

/** 发现所有具体 API 文件路由（不依赖预生成清单；供分发器与一致性测试复用）。 */
export function discoverApiRoutes(): Promise<ApiRouteDiscoveryEntry[]> {
    if (!discoveredRoutesPromise) {
        discoveredRoutesPromise = (async () => {
            const fromGlob = discoverRoutesFromViteGlob();
            if (fromGlob) return fromGlob;
            return discoverRoutesFromFileSystem();
        })();
    }
    return discoveredRoutesPromise;
}

function compileRoutes(entries: ApiRouteDiscoveryEntry[]): Map<number, CompiledRoute[]> {
    const bySegmentCount = new Map<number, CompiledRoute[]>();
    for (const { path, handlers } of entries) {
        const segments = path
            .split('/')
            .filter(Boolean)
            .map((segment) => (segment.startsWith('$') && segment.length > 1 ? { param: segment.slice(1) } : { value: segment }));
        const route: CompiledRoute = { segments, handlers };
        const bucket = bySegmentCount.get(segments.length);
        if (bucket) bucket.push(route);
        else bySegmentCount.set(segments.length, [route]);
    }
    return bySegmentCount;
}

let compiledRoutesPromise: Promise<Map<number, CompiledRoute[]>> | null = null;

function getRoutesBySegmentCount(): Promise<Map<number, CompiledRoute[]>> {
    if (!compiledRoutesPromise) {
        compiledRoutesPromise = discoverApiRoutes().then(compileRoutes);
    }
    return compiledRoutesPromise;
}

function decodeParam(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/** 按文件路由路径匹配：静态段越多优先级越高，与 Start 文件路由的静态优先规则保持一致。 */
function matchRoute(
    routesBySegmentCount: Map<number, CompiledRoute[]>,
    segments: string[],
): { handlers: ApiStartHandlers; params: Record<string, string> } | null {
    const candidates = routesBySegmentCount.get(segments.length);
    if (!candidates) return null;
    let best: { handlers: ApiStartHandlers; params: Record<string, string>; staticCount: number } | null = null;
    for (const route of candidates) {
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
            best = { handlers: route.handlers, params, staticCount };
        }
    }
    return best ? { handlers: best.handlers, params: best.params } : null;
}

/** Better Auth 前缀端点（wechat 扩展路由优先由自动发现的具体路由命中）。 */
function isBetterAuthPath(pathname: string): boolean {
    return pathname === '/api/auth' || pathname.startsWith('/api/auth/');
}

/** 自动发现的路由中每个方法处理器都由 apiHandlers 包装过；未声明的方法不回落到 ANY（ANY 是未匹配方法的 404 兜底）。 */
function methodHandlerOf(handlers: ApiStartHandlers, method: string): ApiStartHandler | undefined {
    return handlers[method as keyof ApiStartHandlers];
}

/**
 * 进程内 API 分发器：按与 TanStack Start server routes 相同的文件路由路由请求。
 * 用于 server function、冒烟测试，以及非 Start 运行环境的直接调用。
 */
export async function dispatchApiRequest(request: Request): Promise<Response> {
    if (request.method.toUpperCase() === 'OPTIONS') return preflightResponse(request);

    const url = new URL(request.url);
    let pathname = url.pathname;
    if (pathname.length > 1) pathname = pathname.replace(/\/+$/, '');
    const segments = pathname.split('/').filter(Boolean);
    const method = request.method.toUpperCase();

    const routesBySegmentCount = await getRoutesBySegmentCount();
    const match = matchRoute(routesBySegmentCount, segments);
    if (match) {
        const handler = methodHandlerOf(match.handlers, method);
        if (handler) return handler({ request, params: match.params });
        // 已命中具体文件路由但方法未声明时，直接回 404，不再回落到 Better Auth 通配（与 TanStack Start 原生文件路由一致）
        return executeApiHandler(() => apiNotFoundResponse(pathname), request, {});
    }

    if (isBetterAuthPath(pathname)) {
        const authHandler = methodHandlerOf(betterAuthHandlers, method) ?? betterAuthHandlers.ANY;
        if (authHandler) return authHandler({ request, params: {} });
    }

    return executeApiHandler(() => apiNotFoundResponse(pathname), request, {});
}

export async function handleApiRequest(request: Request): Promise<Response> {
    return dispatchApiRequest(request);
}

export const apiDispatcher = {
    fetch: (request: Request): Promise<Response> => dispatchApiRequest(request),
};
