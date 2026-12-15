import { handleApiRequest } from '~/server/api-dispatch';

/**
 * SSR 期间 `$fetch('/api/...')` 的进程内执行器：
 * 直接把请求交给 API 分发器，不经过回环 HTTP，也不依赖相对 URL 解析。
 */
export function installServerFetcher(baseOrigin = 'http://localhost') {
    (
        globalThis as {
            __ME_SERVER_FETCH__?: (url: string, init: { method: string; headers: Record<string, string>; body?: BodyInit | null }) => Promise<Response>;
        }
    ).__ME_SERVER_FETCH__ = async (path, init) => {
        const url = new URL(path, baseOrigin);
        const headers = new Headers(init.headers);
        if (!headers.has('host')) headers.set('host', url.host);
        const request = new Request(url, {
            method: init.method,
            headers,
            body: init.method === 'GET' || init.method === 'HEAD' ? undefined : (init.body ?? undefined),
        });
        return handleApiRequest(request);
    };
}
