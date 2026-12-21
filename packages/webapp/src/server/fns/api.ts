import { getRequestHeaders } from '@tanstack/vue-start/server';
import { dispatchApiRequest } from '../api-dispatcher';

/** 在 server function / loader 内调用本应用 API：转发当前请求头，不经过回环 HTTP。 */
export async function apiFetchServer<T = unknown>(path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}): Promise<T> {
    const headers = new Headers(getRequestHeaders());
    for (const [k, v] of Object.entries(init.headers ?? {})) headers.set(k, v);
    const res = await dispatchApiRequest(
        new Request(new URL(path, 'http://localhost'), {
            method: init.method ?? 'GET',
            headers,
            body: init.method && init.method !== 'GET' ? init.body : undefined,
        }),
    );
    const text = await res.text();
    let data: unknown = undefined;
    if (text) {
        try {
            data = JSON.parse(text);
        } catch {
            data = text;
        }
    }
    if (!res.ok) {
        const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : undefined;
        const message =
            (typeof record?.statusMessage === 'string' && record.statusMessage) ||
            (typeof record?.message === 'string' && record.message) ||
            `请求失败（${res.status}）`;
        throw Object.assign(new Error(message), { status: res.status, statusCode: res.status, data, statusMessage: message });
    }
    return data as T;
}
