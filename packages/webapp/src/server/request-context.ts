import { AsyncLocalStorage } from 'node:async_hooks';

interface RequestContext {
    request: Request;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function withRequestContext<T>(request: Request, fn: () => T): T {
    return storage.run({ request }, fn);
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
