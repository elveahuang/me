import type { H3Event } from 'h3';
import { createError } from 'h3';

/**
 * 带硬上限地读取请求体原始字节，不做解码、不解析。
 *
 * h3 1.15 的 `readBody`/`readRawBody` 没有任何体积参数：它们先把整个请求体读进内存，再解析/返回。
 * 只按 `Content-Length` 预检等于把上限交给客户端自觉——`Transfer-Encoding: chunked`
 * 压根没有长度头，一条几百 MB 的请求就会被完整缓冲住。
 *
 * 这里按 Web ReadableStream 逐块累计：一旦越限就丢掉已缓冲分片并停止保存，但继续把流读干——
 * 直接 cancel/销毁会连响应一起撕掉，客户端只能看到连接重置而不是明确的 413。
 */
function formatByteLimit(bytes: number): string {
    if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')}MB`;
    return `${Math.floor(bytes / 1024)}KB`;
}

const H3_RAW_BODY = Symbol.for('h3RawBody');

function getBodyStream(event: H3Event): ReadableStream<Uint8Array> | null {
    const anyEvent = event as unknown as { _requestBody?: unknown; web?: { request?: { body?: ReadableStream<Uint8Array> | null } } };
    const raw = anyEvent._requestBody ?? anyEvent.web?.request?.body;
    if (raw && typeof (raw as ReadableStream).getReader === 'function') {
        return raw as ReadableStream<Uint8Array>;
    }
    return null;
}

function readNodeIncomingStream(req: NodeJS.ReadableStream): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        req.on('data', (piece: Buffer | string) => {
            chunks.push(Buffer.isBuffer(piece) ? piece : Buffer.from(piece));
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
    });
}

export async function readCappedBodyBytes(event: H3Event, maxBytes: number): Promise<Buffer> {
    const stream = getBodyStream(event);
    const chunks: Uint8Array[] = [];
    let size = 0;
    let exceeded = false;

    if (stream) {
        const reader = stream.getReader();
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;
                if (exceeded) continue;
                if (size + value.byteLength > maxBytes) {
                    exceeded = true;
                    chunks.length = 0;
                    size = 0;
                    continue;
                }
                chunks.push(value);
                size += value.byteLength;
            }
        } finally {
            reader.releaseLock();
        }
        // 标记流已被消费，避免后续再读时挂起
        (event as unknown as { _requestBody?: unknown })._requestBody = Buffer.alloc(0);
    } else {
        const nodeReq = event.node?.req as unknown as NodeJS.ReadableStream | undefined;
        const body = nodeReq ? await readNodeIncomingStream(nodeReq) : Buffer.alloc(0);
        if (body.length > maxBytes) exceeded = true;
        else return body;
    }

    if (exceeded) {
        throw createError({ statusCode: 413, statusMessage: `请求体过大（上限 ${formatByteLimit(maxBytes)}）` });
    }

    return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

/**
 * 按字节封顶读完请求体，并把结果写入 h3 自己的缓存位，让后续 `readMultipartFormData`/`readBody`
 * 复用这段已校验过的字节，而不是再消费一次流。
 *
 * 同时把 `event._requestBody` 替换为 Buffer：h3 `readRawBody` 的优先级是
 * `event._requestBody → event.web.request.body → req[Symbol]`，消费完流后必须覆盖第一项，
 * 否则下游会尝试再次读取已锁定的 ReadableStream。
 */
export async function readCappedBodyIntoH3Cache(event: H3Event, maxBytes: number): Promise<Buffer> {
    const nodeReq = event.node?.req as unknown as Record<symbol, unknown> | undefined;
    const cached = nodeReq?.[H3_RAW_BODY];
    if (Buffer.isBuffer(cached)) {
        (event as unknown as { _requestBody?: unknown })._requestBody = cached;
        return cached;
    }
    const bytes = await readCappedBodyBytes(event, maxBytes);
    (event as unknown as { _requestBody?: unknown })._requestBody = bytes;
    if (nodeReq) nodeReq[H3_RAW_BODY] = bytes;
    return bytes;
}

/** 带硬上限地读取请求体文本（UTF-8）。用于需要拿原始报文做验签等非 JSON 解析的场景。 */
export async function readCappedBodyText(event: H3Event, maxBytes: number): Promise<string> {
    return (await readCappedBodyBytes(event, maxBytes)).toString('utf8');
}

const DEFAULT_JSON_BODY_BYTES = 256 * 1024;
export const ADMIN_BODY_LIMIT_BYTES = 1024 * 1024;

/** 带硬上限地读取并解析 JSON 请求体。空请求体返回 undefined；非法 JSON 回 400。 */
export async function readCappedJsonBody<T>(event: H3Event, maxBytes = DEFAULT_JSON_BODY_BYTES): Promise<T> {
    const text = await readCappedBodyText(event, maxBytes);
    if (!text) return undefined as T;
    try {
        return JSON.parse(text) as T;
    } catch {
        throw createError({ statusCode: 400, statusMessage: '请求体不是合法 JSON' });
    }
}
