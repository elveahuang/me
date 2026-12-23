import type { StorageConfig } from '../../db/schema';
import { createApiError as createError } from '../errors';

/**
 * 允许的 MIME 前缀校验；列表为空或包含整体通配符（星号或 星号/星号）表示不限制。
 * 规则与服务端下发后 Web/Mobile 本地校验保持同一语义：规则与输入统一 trim + 小写，`type/*` 按前缀匹配。
 */
export function isMimeAllowed(config: Pick<StorageConfig, 'allowedMimeTypes'>, mimeType: string): boolean {
    const rules = (config.allowedMimeTypes ?? []).map((rule) => String(rule).trim().toLowerCase()).filter(Boolean);
    if (!rules.length || rules.includes('*/*') || rules.includes('*')) return true;
    const normalized = mimeType.trim().toLowerCase();
    return rules.some((rule) => (rule.endsWith('/*') ? normalized.startsWith(rule.slice(0, -1)) : normalized === rule));
}

/** maxFileSizeMb 的允许上限：2048MB 折算字节已超出 attachments.size（int4）范围 1 字节 */
export const MAX_FILE_SIZE_MB_LIMIT = 2047;

/**
 * 单个文件的体积上限（字节）。
 * assertFileSize 与 POST policy 的 content-length-range 都取这一处，避免两条上传通道各算一份。
 */
export function fileSizeLimitBytes(maxFileSizeMb: number | null | undefined): number {
    return (maxFileSizeMb || 20) * 1024 * 1024;
}

export function assertFileSize(config: Pick<StorageConfig, 'maxFileSizeMb'>, size: number) {
    if (size > fileSizeLimitBytes(config.maxFileSizeMb)) {
        throw createError({ statusCode: 400, statusMessage: `文件超过 ${config.maxFileSizeMb}MB 限制` });
    }
}

/**
 * 服务端中转上传的硬上限。
 *
 * readMultipartFormData() 会把整个请求体读进内存，因此必须在解析前依据
 * Content-Length 拒绝超大请求，否则单次上传就可能耗尽 Node 进程内存。
 * 该上限同时作为**实际字节**封顶传给 `readCappedBodyBytes`，所以不带长度头的 chunked 请求
 * 也只能把 `relayReadLimitBytes()` 这么多字节留在内存里（此前 chunked 会绕过前置校验被整个缓冲）。
 * 超过该上限的文件应走预签名直传（浏览器 → 对象存储，不经过 Node）。
 */
export const RELAY_UPLOAD_HARD_LIMIT_MB = 64;

/** multipart 边界、字段名、CRLF 等协议开销的宽容量 */
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/** 中转上传的实际上限：取配置值与硬上限中的较小者 */
export function relayLimitBytes(maxFileSizeMb: number | null | undefined): number {
    return Math.min(maxFileSizeMb || 20, RELAY_UPLOAD_HARD_LIMIT_MB) * 1024 * 1024;
}

/**
 * 中转上传在**读取阶段**就要收口的字节上限，与 `assertRelayRequestAllowed` 同一阈值。
 * multipart 解析器只吃整段 Buffer，所以内存上界必须设在读的时候；这个值含协议开销宽容量。
 */
export function relayReadLimitBytes(maxFileSizeMb: number | null | undefined): number {
    return relayLimitBytes(maxFileSizeMb) + MULTIPART_OVERHEAD_BYTES;
}

/**
 * 读取请求体之前的前置校验。
 * 依据 Content-Length 提前拒绝超大请求，省掉一次白读的带宽与解析；
 * 不带长度头的 chunked 请求由 `relayReadLimitBytes` + `readCappedBodyBytes` 的实际字节封顶兜住，
 * 解析后再由 `assertRelayPayloadSize` 校验文件本身体积。
 */
export function assertRelayRequestAllowed(contentLength: unknown, maxFileSizeMb: number | null | undefined): void {
    const limit = relayReadLimitBytes(maxFileSizeMb);
    const length = Number(contentLength);
    if (Number.isFinite(length) && length > limit) {
        // 413 而非 400：语义上是「请求体过大」，前端可据此提示改用直传
        throw createError({
            statusCode: 413,
            statusMessage: `文件超过 ${Math.round(limit / 1024 / 1024)}MB 限制，请压缩后重试或改用直传`,
        });
    }
}

/**
 * 解析 multipart 后再次校验实际字节数。
 * 兼容未携带 Content-Length 的 chunked 请求，也防止伪造长度绕过前置校验。
 */
export function assertRelayPayloadSize(actualBytes: number, maxFileSizeMb: number | null | undefined): void {
    const limit = relayLimitBytes(maxFileSizeMb);
    if (actualBytes > limit) {
        throw createError({
            statusCode: 413,
            statusMessage: `文件超过 ${Math.round(limit / 1024 / 1024)}MB 限制，请压缩后重试或改用直传`,
        });
    }
}

/** 每用户累计存储硬上限：三条上传通道都只限单文件体积，不封顶用户可以反复传满即撑爆桶 */
export const USER_STORAGE_QUOTA_BYTES = 2 * 1024 * 1024 * 1024;

/**
 * 预签名上传台账的有效期。预签名地址本身 15 分钟就过期，但客户端在上传完成后可能隔一段时间才来登记，
 * 给到 24 小时；超过仍未登记的由清理任务删除对象并释放预留。
 */
export const UPLOAD_LEDGER_TTL_MS = 24 * 60 * 60 * 1000;

/** 闸门文案复用，避免预检与登记两条路径给出不同的 413 说明 */
export function checkUserStorageQuota(incomingBytes: number, usedText: string | undefined, reservedText?: string): void {
    const used = Number(usedText ?? '0');
    // 未完成的预签名直传按签发时的声明大小计入：对象可能已经在桶里，只是还没来登记
    const reserved = Number(reservedText ?? '0');
    if (used + reserved + incomingBytes > USER_STORAGE_QUOTA_BYTES) {
        throw createError({
            statusCode: 413,
            statusMessage: `附件总容量已达上限（${Math.round(USER_STORAGE_QUOTA_BYTES / 1024 / 1024 / 1024)}GB），请清理历史附件后重试`,
        });
    }
}
