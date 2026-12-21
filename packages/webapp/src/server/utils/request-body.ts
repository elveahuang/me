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

/* ---------------- multipart 快速解析 ---------------- */

/** 按 `;` 拆分头部参数，引号内的分号不拆 */
function splitHeaderParams(value: string): string[] {
    const out: string[] = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < value.length; i += 1) {
        const ch = value[i]!;
        if (ch === '"' && value[i - 1] !== '\\') quoted = !quoted;
        if (ch === ';' && !quoted) {
            out.push(current);
            current = '';
            continue;
        }
        current += ch;
    }
    out.push(current);
    return out;
}

/** 解析单个 `key=value` 参数，去掉双引号与反斜杠转义 */
function parseHeaderParam(segment: string): [string, string] {
    const eqIndex = segment.indexOf('=');
    if (eqIndex === -1) return [segment.trim().toLowerCase(), ''];
    const key = segment.slice(0, eqIndex).trim().toLowerCase();
    let raw = segment.slice(eqIndex + 1).trim();
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) raw = raw.slice(1, -1).replace(/\\(.)/g, '$1');
    return [key, raw];
}

function extractBoundary(contentType: string | null | undefined): string | null {
    if (!contentType) return null;
    const [type, ...params] = splitHeaderParams(contentType);
    if (type.trim().toLowerCase() !== 'multipart/form-data') return null;
    for (const segment of params) {
        const [key, value] = parseHeaderParam(segment);
        if (key === 'boundary' && value && value.length <= 200) return value;
    }
    return null;
}

function buildMultipartPart(headerText: string, data: Buffer): MultipartPart | null {
    let name: string | undefined;
    let filename: string | undefined;
    let type: string | undefined;
    for (const line of headerText.split('\r\n')) {
        const colon = line.indexOf(':');
        if (colon === -1) continue;
        const key = line.slice(0, colon).trim().toLowerCase();
        const value = line.slice(colon + 1);
        if (key === 'content-disposition') {
            for (const segment of splitHeaderParams(value).slice(1)) {
                const [paramKey, paramValue] = parseHeaderParam(segment);
                if (paramKey === 'name') name = paramValue;
                else if (paramKey === 'filename') filename = paramValue;
            }
        } else if (key === 'content-type') {
            type = value.trim();
        }
    }
    if (name === undefined) return null;
    return { name, filename: filename || undefined, type: type || undefined, data };
}

const MAX_MULTIPART_PARTS = 1000;

/**
 * 直接在原始请求体上切分 multipart/form-data，各分部的 data 都是对同一块 Buffer 的零拷贝视图。
 *
 * 交给 Web FormData 解析时，文件内容会被再复制两次（解析器构造 File 一次、取 arrayBuffer 一次），
 * 64MB 的中转上传峰值内存因此是文件体积的 3 倍。这里只认标准的 CRLF + `--boundary` 结构，
 * 任何不符合预期的情况都返回 null，交给调用方回退到 FormData 解析。
 */
export function parseMultipartBuffer(bytes: Buffer, contentType: string | null | undefined): MultipartPart[] | null {
    const boundary = extractBoundary(contentType);
    if (!boundary) return null;
    const delimiter = Buffer.from(`--${boundary}`, 'latin1');
    const closingDelimiter = Buffer.concat([Buffer.from('\r\n', 'latin1'), delimiter]);

    const first = bytes.indexOf(delimiter);
    if (first === -1) return null;
    let cursor = first + delimiter.length;
    const parts: MultipartPart[] = [];
    for (let guard = 0; guard < MAX_MULTIPART_PARTS; guard += 1) {
        // 分隔符之后只能是 `--`（结束标记）或 CRLF（后面是分部头）
        if (bytes[cursor] === 0x2d && bytes[cursor + 1] === 0x2d) return parts;
        if (bytes[cursor] !== 0x0d || bytes[cursor + 1] !== 0x0a) return null;
        cursor += 2;
        const headerEnd = bytes.indexOf('\r\n\r\n', cursor);
        if (headerEnd === -1) return null;
        const dataStart = headerEnd + 4;
        // 数据段以下一个「CRLF + 分隔符」结束；只从数据区开始找，分部头里不会出现它
        const closing = bytes.indexOf(closingDelimiter, dataStart);
        if (closing === -1) return null;
        const part = buildMultipartPart(bytes.subarray(cursor, headerEnd).toString('utf8'), bytes.subarray(dataStart, closing));
        if (!part) return null;
        parts.push(part);
        cursor = closing + closingDelimiter.length;
    }
    return null;
}

/** 带硬上限地解析 multipart/form-data 请求体，返回兼容的文件与字段片段列表。 */
export async function readCappedMultipart(c: ApiContext, maxBytes: number): Promise<MultipartPart[]> {
    const bytes = await readCappedBodyBytes(c, maxBytes);
    const fast = parseMultipartBuffer(bytes, c.req.header('content-type'));
    if (fast) return fast;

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
