import type { ApiContext } from './api-context';
import { createApiError } from './errors';

/**
 * 按字节上限读取 Web Request 请求体并缓存到 WeakMap<Request, Buffer>，
 * 避免鉴权预读、Multipart 解析或 JSON 解析之间重复消费流或无界缓冲。
 */
function formatByteLimit(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')}MB`;
    return `${Math.floor(bytes / 1024)}KB`;
}

const rawBodyCache = new WeakMap<Request, Buffer>();

export interface MultipartPart {
    name: string;
    filename?: string;
    type?: string;
    data: Buffer;
}

export async function readCappedBodyBytes(c: ApiContext, maxBytes: number): Promise<Buffer> {
    const rawRequest = c.req.raw;
    const cached = rawBodyCache.get(rawRequest);
    if (cached !== undefined) {
        if (cached.length > maxBytes) {
            throw createApiError({ statusCode: 413, statusMessage: `请求体过大（上限 ${formatByteLimit(maxBytes)}）` });
        }
        return cached;
    }

    const stream = rawRequest.body;
    if (!stream) {
        const empty = Buffer.alloc(0);
        rawBodyCache.set(rawRequest, empty);
        return empty;
    }

    const chunks: Buffer[] = [];
    let size = 0;
    let exceeded = false;
    const reader = stream.getReader();
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value || !value.byteLength) continue;
            if (exceeded) continue;
            if (size + value.byteLength > maxBytes) {
                exceeded = true;
                chunks.length = 0;
                size = 0;
                // 立即取消上游流，停止继续接收无界数据
                await reader.cancel('Body limit exceeded').catch(() => undefined);
                break;
            }
            chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
            size += value.byteLength;
        }
    } finally {
        reader.releaseLock();
    }

    if (exceeded) {
        throw createApiError({ statusCode: 413, statusMessage: `请求体过大（上限 ${formatByteLimit(maxBytes)}）` });
    }

    const result = Buffer.concat(chunks);
    rawBodyCache.set(rawRequest, result);
    return result;
}

/** 带硬上限地读取请求体文本（UTF-8）。用于需要拿原始报文做验签等非 JSON 解析的场景。 */
export async function readCappedBodyText(c: ApiContext, maxBytes: number): Promise<string> {
    return (await readCappedBodyBytes(c, maxBytes)).toString('utf8');
}

const DEFAULT_JSON_BODY_BYTES = 256 * 1024;
export const ADMIN_BODY_LIMIT_BYTES = 1024 * 1024;

/** 带硬上限地读取并解析 JSON 请求体。空请求体返回 undefined；非法 JSON 回 400。 */
export async function readCappedJsonBody<T>(c: ApiContext, maxBytes = DEFAULT_JSON_BODY_BYTES): Promise<T> {
    const text = await readCappedBodyText(c, maxBytes);
    if (!text) return undefined as T;
    try {
        return JSON.parse(text) as T;
    } catch {
        throw createApiError({ statusCode: 400, statusMessage: '请求体不是合法 JSON' });
    }
}

/** 管理端/可选 JSON 请求体读取：空正文回落为 `{}`，命中 `ADMIN_BODY_LIMIT_BYTES` 或自定义上限。 */
export async function readOptionalJsonBody<T extends Record<string, unknown> = Record<string, unknown>>(
    c: ApiContext,
    maxBytes = ADMIN_BODY_LIMIT_BYTES,
): Promise<T> {
    return ((await readCappedJsonBody<T>(c, maxBytes)) ?? {}) as T;
}

/** 带硬上限地解析 multipart/form-data 请求体，返回兼容的文件与字段片段列表。 */
export async function readCappedMultipart(c: ApiContext, maxBytes: number): Promise<MultipartPart[]> {
    const bytes = await readCappedBodyBytes(c, maxBytes);
    let formData: FormData;
    try {
        const replay = new Request(c.req.url, {
            method: c.req.method === 'GET' || c.req.method === 'HEAD' ? 'POST' : c.req.method,
            headers: c.req.raw.headers,
            body: new Uint8Array(bytes),
        });
        formData = await replay.formData();
    } catch {
        throw createApiError({ statusCode: 400, statusMessage: '非法的 multipart 表单数据' });
    }

    const parts: MultipartPart[] = [];
    for (const [name, value] of formData.entries()) {
        if (typeof value === 'string') {
            parts.push({ name, data: Buffer.from(value, 'utf8') });
        } else {
            const ab = await value.arrayBuffer();
            parts.push({
                name,
                filename: value.name || undefined,
                type: value.type || undefined,
                data: Buffer.from(ab),
            });
        }
    }
    return parts;
}
