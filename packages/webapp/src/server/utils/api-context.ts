/**
 * 轻量 API 请求上下文（无框架依赖）：
 * 供各 domain handler 使用统一的 req/query/param/header/json/html/redirect 便捷方法，
 * 同时保持标准 Web Request / Response 语义。
 */

export interface ApiRequestView {
    raw: Request;
    method: string;
    url: string;
    header(name: string): string | undefined;
    query(): Record<string, string>;
    query(name: string): string | undefined;
    param(): Record<string, string>;
    param(name: string): string;
}

class ApiRequestViewImpl implements ApiRequestView {
    readonly raw: Request;
    readonly method: string;
    readonly url: string;
    private readonly urlObj: URL;

    constructor(
        request: Request,
        private readonly params: Record<string, string>,
    ) {
        this.raw = request;
        this.method = request.method;
        this.url = request.url;
        this.urlObj = new URL(request.url);
    }

    header(name: string): string | undefined {
        return this.raw.headers.get(name) ?? undefined;
    }

    query(): Record<string, string>;
    query(name: string): string | undefined;
    query(name?: string): string | Record<string, string> | undefined {
        if (name === undefined) {
            const out: Record<string, string> = {};
            for (const [key, value] of this.urlObj.searchParams.entries()) {
                if (!(key in out)) out[key] = value;
            }
            return out;
        }
        return this.urlObj.searchParams.get(name) ?? undefined;
    }

    param(): Record<string, string>;
    param(name: string): string;
    param(name?: string): string | Record<string, string> {
        if (name === undefined) return { ...this.params };
        return this.params[name] ?? '';
    }
}

export class ApiContext {
    readonly req: ApiRequestView;
    private readonly headerEntries: Array<[string, string]> = [];

    constructor(
        readonly request: Request,
        params: Record<string, string> = {},
    ) {
        this.req = new ApiRequestViewImpl(request, params);
    }

    header(name: string, value: string, options?: { append?: boolean }): void {
        if (options?.append) {
            this.headerEntries.push([name, value]);
        } else {
            const lower = name.toLowerCase();
            for (let i = this.headerEntries.length - 1; i >= 0; i -= 1) {
                if (this.headerEntries[i]![0].toLowerCase() === lower) this.headerEntries.splice(i, 1);
            }
            this.headerEntries.push([name, value]);
        }
    }

    private mergedHeaders(init?: HeadersInit): Headers {
        const headers = new Headers();
        for (const [name, value] of this.headerEntries) headers.append(name, value);
        if (init) {
            new Headers(init).forEach((value, key) => headers.set(key, value));
        }
        return headers;
    }

    json(data: unknown, status = 200, headers?: HeadersInit): Response {
        const outHeaders = this.mergedHeaders({ 'content-type': 'application/json; charset=UTF-8', ...toHeaderRecord(headers) });
        const body = JSON.stringify(data) ?? '';
        return new Response(body, { status, headers: outHeaders });
    }

    text(text: string, status = 200, headers?: HeadersInit): Response {
        const outHeaders = this.mergedHeaders({ 'content-type': 'text/plain; charset=UTF-8', ...toHeaderRecord(headers) });
        return new Response(text, { status, headers: outHeaders });
    }

    html(html: string, status = 200, headers?: HeadersInit): Response {
        const outHeaders = this.mergedHeaders({ 'content-type': 'text/html; charset=UTF-8', ...toHeaderRecord(headers) });
        return new Response(html, { status, headers: outHeaders });
    }

    redirect(location: string, status = 302): Response {
        const headers = this.mergedHeaders();
        headers.set('Location', location);
        return new Response(null, { status, headers });
    }

    newResponse(body: BodyInit | null = null, init: ResponseInit = {}): Response {
        const headers = this.mergedHeaders(init.headers);
        return new Response(body, { ...init, headers });
    }
}

function toHeaderRecord(headers?: HeadersInit): Record<string, string> {
    const out: Record<string, string> = {};
    if (!headers) return out;
    new Headers(headers).forEach((value, key) => {
        out[key] = value;
    });
    return out;
}

export type ApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS' | 'HEAD' | 'ANY';

export type ApiRouteHandler = (c: ApiContext) => Response | Promise<Response>;

export type ApiRouteHandlers = Partial<Record<ApiMethod, ApiRouteHandler>>;

/** 以 `"METHOD /full/path"` 为键的路由处理器表（`:id` 为动态段，`*` 为通配前缀）。 */
export type ApiRouteMap = Record<string, ApiRouteHandler>;

export type ApiRouteTable = Record<string, ApiRouteHandlers>;
