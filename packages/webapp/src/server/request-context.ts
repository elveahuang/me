import { AsyncLocalStorage } from 'node:async_hooks';

interface RequestContext {
    request?: Request;
    requestId?: string;
}

/** 请求内部缓存：同一请求内多处（鉴权、SSR server function、业务服务）复用一次会话查询等结果 */
export interface RequestMemo {
    session?: Promise<unknown>;
}

const storage = new AsyncLocalStorage<RequestContext>();
const requestMemos = new WeakMap<Request, RequestMemo>();

export function withRequestContext<T>(request: Request, fn: () => T): T {
    return storage.run({ request }, fn);
}

/**
 * 在当前请求内取一份记忆化的结果；同一请求对象的并发调用共享同一个 Promise（只发一次底层查询）。
 * 脱离请求上下文（后台任务）时直接执行，不做缓存。失败不缓存，允许后续用别的路径重试。
 */
export function memoizeForRequest<K extends keyof RequestMemo, T>(key: K, compute: () => Promise<T>): Promise<T> {
    const request = storage.getStore()?.request;
    if (!request) return compute();
    let memo = requestMemos.get(request);
    if (!memo) {
        memo = {};
        requestMemos.set(request, memo);
    }
    const cached = memo[key];
    if (cached) return cached as Promise<T>;
    const pending = compute();
    memo[key] = pending;
    pending.catch(() => {
        if (memo![key] === pending) memo![key] = undefined;
    });
    return pending;
}

/**
 * 脱离请求上下文执行后台任务：空 store 覆盖当前 AsyncLocalStorage 上下文，
 * 避免长任务持有 Request 引用或让 getCurrentRequest()/getClientIp() 读到过期请求。
 */
export function withRequestContextless<T>(fn: () => T): T {
    return storage.run({}, fn);
}

export function withRequestId<T>(requestId: string, fn: () => T): T {
    const current = storage.getStore();
    return storage.run({ ...(current ?? {}), requestId }, fn);
}

export function getCurrentRequest(): Request | undefined {
    return storage.getStore()?.request;
}

export function getCurrentRequestId(): string | undefined {
    return storage.getStore()?.requestId;
}
