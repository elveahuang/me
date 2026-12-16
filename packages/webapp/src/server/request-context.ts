import { AsyncLocalStorage } from 'node:async_hooks';

interface RequestContext {
    request?: Request;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function withRequestContext<T>(request: Request, fn: () => T): T {
    return storage.run({ request }, fn);
}

/**
 * 脱离请求上下文执行后台任务：空 store 覆盖当前 AsyncLocalStorage 上下文，
 * 避免长任务持有 Request 引用或让 getCurrentRequest()/getClientIp() 读到过期请求。
 */
export function withRequestContextless<T>(fn: () => T): T {
    return storage.run({}, fn);
}

export function getCurrentRequest(): Request | undefined {
    return storage.getStore()?.request;
}

export function installServerGlobals() {
    (globalThis as { __ME_SSR_HEADERS__?: () => Record<string, string> | undefined }).__ME_SSR_HEADERS__ = () => {
        const request = getCurrentRequest();
        if (!request) return undefined;
        const headers: Record<string, string> = {};
        const cookie = request.headers.get('cookie');
        if (cookie) headers.cookie = cookie;
        const authorization = request.headers.get('authorization');
        if (authorization) headers.authorization = authorization;
        return headers;
    };
}
