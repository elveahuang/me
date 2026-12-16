/**
 * `$fetch` 兼容封装。
 *
 * 客户端走标准 fetch（同源相对路径 + credentials: 'include'）；
 * SSR 阶段通过服务端注入的 `globalThis.__ME_SERVER_FETCH__` 直接调用本进程的 API 分发器，
 * 避免在服务端渲染期间发回环 HTTP 请求，也不依赖相对 URL 的解析。
 */

type QueryValue = string | number | boolean | null | undefined;
export interface FetchOptions {
    method?: string;
    query?: Record<string, QueryValue | QueryValue[]>;
    body?: unknown;
    headers?: HeadersInit;
    responseType?: 'json' | 'text' | 'blob' | 'arrayBuffer';
    credentials?: RequestCredentials;
    signal?: AbortSignal;
    /** 请求超时（ms）；调用方自带 signal 时以调用方取消语义优先 */
    timeoutMs?: number;
}

const DEFAULT_FETCH_TIMEOUT_MS = 30_000;

type ServerFetch = (path: string, init: { method: string; headers: Record<string, string>; body?: BodyInit | null }) => Promise<Response>;

declare global {
    var __ME_SERVER_FETCH__: ServerFetch | undefined;
}

function buildQueryString(query?: FetchOptions['query']): string {
    if (!query) return '';
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
        if (value === undefined || value === null) continue;
        if (Array.isArray(value)) {
            for (const item of value) {
                if (item !== undefined && item !== null) params.append(key, String(item));
            }
        } else {
            params.append(key, String(value));
        }
    }
    const serialized = params.toString();
    return serialized ? `?${serialized}` : '';
}

function appendQuery(path: string, queryString: string): string {
    if (!queryString) return path;
    return `${path}${path.includes('?') ? '&' : '?'}${queryString.slice(1)}`;
}

function serializeBody(body: unknown, headers: Record<string, string>): { body?: BodyInit | null; headers: Record<string, string> } {
    if (body === undefined || body === null) return { body: null, headers };
    if (typeof FormData !== 'undefined' && body instanceof FormData) return { body, headers };
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
        if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/x-www-form-urlencoded';
        return { body, headers };
    }
    if (typeof Blob !== 'undefined' && body instanceof Blob) return { body, headers };
    if (typeof body === 'string' || body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return { body: body as BodyInit, headers };
    if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
    return { body: JSON.stringify(body), headers };
}

function buildFetchError(status: number, payload: unknown, fallbackText: string): Error {
    const data = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : undefined;
    const statusMessage =
        (typeof data?.statusMessage === 'string' && data.statusMessage) ||
        (typeof data?.message === 'string' && data.message) ||
        (data?.data && typeof (data.data as { statusMessage?: unknown }).statusMessage === 'string'
            ? (data.data as { statusMessage: string }).statusMessage
            : undefined);
    const message = statusMessage || fallbackText || `请求失败（${status}）`;
    const error = new Error(message) as Error & {
        status?: number;
        statusCode?: number;
        statusMessage?: string;
        data?: unknown;
    };
    error.status = status;
    error.statusCode = status;
    error.statusMessage = message;
    error.data = payload ?? { statusCode: status, message };
    return error;
}

/** 给异步调用接入取消/超时信号：SSR 进程内分发不消费 fetch signal，需要在外层竞速兜底 */
function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(signal.reason ?? new Error('请求已取消'));
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(signal.reason ?? new Error('请求已取消'));
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            (value) => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            (error) => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

async function parseResponse(res: Response, responseType?: FetchOptions['responseType']): Promise<unknown> {
    if (res.status === 204 || res.status === 205) return undefined;
    if (responseType === 'text') return res.text();
    if (responseType === 'blob') return res.blob();
    if (responseType === 'arrayBuffer') return res.arrayBuffer();
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
        const text = await res.text();
        if (!text) return undefined;
        try {
            return JSON.parse(text);
        } catch {
            // 网关/代理返回声称 JSON 的 HTML 错误页时保留原文，交由错误分支带状态码归一，避免裸露 SyntaxError
            return text;
        }
    }
    const text = await res.text();
    return text || undefined;
}

export async function $fetch<T = unknown>(path: string, options: FetchOptions = {}): Promise<T> {
    const method = (options.method ?? 'GET').toUpperCase();
    const url = appendQuery(path, buildQueryString(options.query));
    const headers: Record<string, string> = {};
    if (options.headers) {
        new Headers(options.headers).forEach((value, key) => {
            headers[key] = value;
        });
    }
    const serialized = serializeBody(options.body, headers);

    const isServer = typeof window === 'undefined';
    /** 超时与调用方 signal 合并：有 timeout 时创建内部 controller；调用方已传 signal 则不再覆盖其取消语义 */
    const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    const timeoutController = !options.signal && timeoutMs > 0 ? new AbortController() : null;
    const timeoutTimer =
        timeoutController !== null ? setTimeout(() => timeoutController.abort(new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`)), timeoutMs) : null;
    const signal = options.signal ?? timeoutController?.signal;
    let res: Response;
    try {
        if (isServer && typeof globalThis.__ME_SERVER_FETCH__ === 'function') {
            if (!headers.cookie && !headers.Cookie) {
                const ssrHeaders = (globalThis as { __ME_SSR_HEADERS__?: () => Record<string, string> | undefined }).__ME_SSR_HEADERS__?.();
                if (ssrHeaders) {
                    for (const [key, value] of Object.entries(ssrHeaders)) {
                        if (value && !headers[key] && !headers[key.toLowerCase()]) headers[key] = value;
                    }
                }
            }
            res = await raceWithSignal(
                globalThis.__ME_SERVER_FETCH__(url, {
                    method,
                    headers,
                    body: serialized.body,
                }),
                signal,
            );
        } else {
            res = await fetch(url, {
                method,
                headers: serialized.headers,
                body: method === 'GET' || method === 'HEAD' ? undefined : serialized.body,
                credentials: options.credentials ?? 'include',
                signal,
            });
        }
    } catch (error) {
        if (timeoutController?.signal.aborted) {
            const timeoutError = new Error(`请求超时（${Math.round(timeoutMs / 1000)} 秒），请检查网络后重试`);
            throw Object.assign(timeoutError, { status: 0, statusCode: 0, cause: error });
        }
        throw error;
    } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer);
    }

    const payload = await parseResponse(res, options.responseType);
    if (!res.ok) {
        throw buildFetchError(res.status, payload, res.statusText);
    }
    return payload as T;
}

export default $fetch;
