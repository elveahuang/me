import type { StorageConfig } from '../../db/schema';
import { getObject } from './client';

/**
 * 有界读取对象存储内容（带总字节上限与读取超时）。
 * 超限或超时立即销毁上游流并返回 null；监听 close/error 避免流提前关闭时 Promise 悬挂。
 */
export async function getObjectBounded(
    config: StorageConfig,
    key: string,
    maxBytes: number,
    timeoutMs = 15_000,
): Promise<{ buffer: Buffer; contentType?: string } | null> {
    const object = await getObject(config, key);
    const body = object.Body as unknown as
        (NodeJS.ReadableStream & { destroy?: () => void; on: (event: string, listener: (...args: unknown[]) => void) => void }) | undefined;
    if (!body) return null;

    return new Promise((resolve) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let settled = false;
        const finish = (result: { buffer: Buffer; contentType?: string } | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve(result);
        };
        const timer = setTimeout(() => {
            body.destroy?.();
            finish(null);
        }, timeoutMs);
        timer.unref?.();

        body.on('data', (chunk: Buffer | Uint8Array) => {
            if (settled) return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            if (size + buf.byteLength > maxBytes) {
                body.destroy?.();
                finish(null);
                return;
            }
            chunks.push(buf);
            size += buf.byteLength;
        });
        body.on('end', () => finish({ buffer: Buffer.concat(chunks), contentType: object.ContentType }));
        body.on('close', () => finish(null));
        body.on('error', () => finish(null));
    });
}
