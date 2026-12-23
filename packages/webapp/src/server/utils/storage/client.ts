import {
    DeleteObjectCommand,
    DeleteObjectsCommand,
    GetObjectCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { StorageConfig } from '../../db/schema';
import { createApiError as createError } from '../errors';
import { errorLogFields, logger } from '../logger';
import { normalizeAttachmentCategory } from './config';
import { fileSizeLimitBytes } from './policy';

/** 未配置 publicBaseUrl 时，预签名下载 URL 的有效期（秒） */
const DEFAULT_PRESIGN_EXPIRES = 3600;

/** 按配置指纹缓存 S3Client，避免列表页为每条附件预签名时重复创建连接池 */
const s3ClientCache = new Map<string, S3Client>();

export function clearS3Clients(): void {
    for (const client of s3ClientCache.values()) {
        try {
            client.destroy();
        } catch {
            // ignore destroy errors
        }
    }
    s3ClientCache.clear();
}

/**
 * 与桶建连的超时（毫秒）。TCP 层卡住（对端端口开着但进程挂死、防火墙 drop）时
 * NodeHttpHandler 只认这个值；不给就是 `socket.connect()` 无超时，请求永久悬挂。
 */
const S3_CONNECTION_TIMEOUT_MS = 5_000;
/** 元数据类调用（Head/List/Delete/取响应头）的响应超时 */
const S3_REQUEST_TIMEOUT_MS = 15_000;
/**
 * 服务端中转写入的响应超时。正文最大 64MB（见 RELAY_UPLOAD_HARD_LIMIT_MB），
 * 传输时间随带宽变化，不能用元数据那档 15s 去掐它。
 */
const S3_UPLOAD_REQUEST_TIMEOUT_MS = 120_000;
/** 重试次数：超时属于可重试错误，默认 3 次会把挂死网关放大成 3 倍等待 */
const S3_MAX_ATTEMPTS = 2;

export interface S3ClientOptions {
    /** 响应超时；只对「等响应」收口，不影响预签名这类纯本地计算 */
    requestTimeoutMs?: number;
    maxAttempts?: number;
}

/**
 * 创建 S3 客户端。**超时必须在这里给**：AWS SDK 的 `requestTimeout` 默认是 0（不超时），
 * 而且客户端顶层的 `requestTimeout`/`connectionTimeout` 根本不会传进默认 handler
 * （生成码是 `NodeHttpHandler.create(config?.requestHandler ?? defaultConfigProvider)`），
 * 只有塞进 `requestHandler` 的构造参数里才生效；另外 `requestTimeout` 单独用只会打 WARN
 * 并继续挂着，必须配 `throwOnRequestTimeout: true` 才真正中断。
 */
export function createS3Client(config: StorageConfig, options: S3ClientOptions = {}): S3Client {
    return new S3Client({
        endpoint: config.endpoint,
        region: config.region || 'us-east-1',
        forcePathStyle: config.forcePathStyle,
        credentials: {
            accessKeyId: config.accessKeyId,
            secretAccessKey: config.secretAccessKey,
        },
        // 部分自建网关（RustFS 前面的反代）不支持校验和流式签名，保持与通用 S3 客户端一致的行为
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
        maxAttempts: options.maxAttempts ?? S3_MAX_ATTEMPTS,
        requestHandler: {
            connectionTimeout: S3_CONNECTION_TIMEOUT_MS,
            requestTimeout: options.requestTimeoutMs ?? S3_REQUEST_TIMEOUT_MS,
            throwOnRequestTimeout: true,
        },
    });
}

/**
 * 复用 S3Client：以配置 id + 连接指纹 + 超时选项为 key 缓存。
 * 配置更新/删除时会通过 invalidateStorageConfigCache() 销毁并清空。
 */
export function getS3Client(config: StorageConfig, options: S3ClientOptions = {}): S3Client {
    const key = [
        config.id,
        config.endpoint,
        config.region,
        config.bucket,
        config.forcePathStyle ? '1' : '0',
        config.accessKeyId,
        config.secretAccessKey,
        options.requestTimeoutMs ?? S3_REQUEST_TIMEOUT_MS,
        options.maxAttempts ?? S3_MAX_ATTEMPTS,
    ].join('\u0000');
    const cached = s3ClientCache.get(key);
    if (cached) return cached;
    const client = createS3Client(config, options);
    s3ClientCache.set(key, client);
    return client;
}

/**
 * 按明确的对象 key 列表删除对象（强制删除存储配置前清理该配置登记过的附件对象）。
 * - 只删除传入的 key，不按 prefix 扫桶：多个存储配置可能共用同一桶甚至同一前缀，按前缀清空会误删其他配置的对象；
 * - 每批最多 1000 个 key（DeleteObjects 上限），并检查响应中的 Errors，部分失败必须抛出而不是静默计数。
 * 不提供按前缀清空整个桶的函数，避免调用方误用造成跨配置误删。
 */
export async function deleteStorageObjectsByKeys(config: StorageConfig, keys: string[]): Promise<{ deletedCount: number }> {
    const uniqueKeys = [...new Set(keys.filter((key) => Boolean(key)))];
    if (!uniqueKeys.length) return { deletedCount: 0 };
    const client = getS3Client(config);
    let deletedCount = 0;
    for (let i = 0; i < uniqueKeys.length; i += 1000) {
        const batch = uniqueKeys.slice(i, i + 1000);
        const result = await client.send(
            new DeleteObjectsCommand({
                Bucket: config.bucket,
                Delete: { Objects: batch.map((Key) => ({ Key })), Quiet: false },
            }),
        );
        const failed = (result.Errors ?? []).filter((item) => item.Key);
        if (failed.length) {
            const summary = failed
                .slice(0, 3)
                .map((item) => `${item.Key}(${item.Code ?? 'unknown'})`)
                .join(', ');
            throw new Error(`对象存储删除失败 ${failed.length} 个对象: ${summary}`);
        }
        deletedCount += batch.length;
    }
    return { deletedCount };
}

/** 生成对象 key：`{prefix}/{category}/{yyyy}/{mm}/{dd}/{uuid}-{安全文件名}` */
export function buildObjectKey(config: Pick<StorageConfig, 'prefix'>, filename: string, category = 'other'): string {
    const now = new Date();
    const year = now.getUTCFullYear();
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const prefix = (config.prefix || 'uploads').replace(/^\/+|\/+$/g, '');
    const safeName = sanitizeFilename(filename);
    const safeCategory = normalizeAttachmentCategory(category);
    const day = String(now.getUTCDate()).padStart(2, '0');
    return `${prefix}/${safeCategory}/${year}/${month}/${day}/${crypto.randomUUID()}-${safeName}`;
}

/**
 * 清洗文件名：去掉路径分隔符与控制字符，保留扩展名。
 * 防目录穿越（../）与对象 key 污染，同时保证中文名可用。
 */
export function sanitizeFilename(filename: string): string {
    const base = (filename || 'file').split(/[\\/]/).pop() ?? 'file';
    const cleaned = base
        .replace(/[\u0000-\u001f\u007f"]/g, '')
        .replace(/\.{2,}/g, '.')
        .trim();
    const safe = cleaned.replace(/[^\w\u4e00-\u9fa5.\-()（）\s]/g, '_');
    return safe.slice(0, 120) || 'file';
}

/**
 * publicBaseUrl 归一：留空表示私有桶；否则必须是 http(s) 绝对地址，不带凭据、查询串或片段，并去掉尾部斜杠。
 * 它会被原样拼进每一条附件地址下发到客户端，写成 javascript: 或带用户名密码的地址会直接外泄。
 */
export function normalizePublicBaseUrl(raw: unknown): string {
    const value = String(raw ?? '').trim();
    if (!value) return '';
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        throw createError({ statusCode: 400, statusMessage: 'publicBaseUrl 不是合法 URL' });
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw createError({ statusCode: 400, statusMessage: 'publicBaseUrl 仅允许 http/https 协议' });
    }
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw createError({ statusCode: 400, statusMessage: 'publicBaseUrl 不能包含凭据、查询串或片段' });
    }
    return value.replace(/\/+$/, '');
}

/** 拼接公共访问地址（仅当配置了 publicBaseUrl） */
export function buildPublicUrl(config: Pick<StorageConfig, 'publicBaseUrl' | 'endpoint' | 'bucket' | 'forcePathStyle'>, key: string): string | null {
    if (!config.publicBaseUrl) return null;
    const base = config.publicBaseUrl.replace(/\/+$/, '');
    return `${base}/${key.split('/').map(encodeURIComponent).join('/')}`;
}

/**
 * 预签名上传地址（PUT 语义，供前端直传大文件）。
 *
 * 安全边界：S3 的 PUT 预签名 URL **无法**携带 content-length-range 条件
 * （那是 POST policy 的能力），所以这里签发的地址本身不限制体积。
 * 上限由两步兜底保证：
 *   1. 登记时 `/api/attachments/complete` 会 HeadObject 读真实大小并比对配置上限；
 *   2. 超限的对象会被立即删除并拒绝登记。
 * 因此 attacker 即使直传了超大对象，也无法把它变成可用附件或长期占用配额。
 */
export async function presignUpload(config: StorageConfig, key: string, mimeType: string, expiresIn = 900): Promise<string> {
    const client = getS3Client(config);
    return getSignedUrl(
        client,
        new PutObjectCommand({
            Bucket: config.bucket,
            Key: key,
            ContentType: mimeType || 'application/octet-stream',
        }),
        { expiresIn },
    );
}

export interface PresignedPost {
    url: string;
    fields: Record<string, string>;
    maxBytes: number;
    expiresIn: number;
}

/**
 * 生成带体积上限的预签名直传表单（presigned POST）。
 *
 * 相比 PUT 预签名 URL，POST policy 可携带 `content-length-range` 条件，
 * 由对象存储**在写入前**强制拒绝超限上传，适合希望完全避免超大对象落盘的场景。
 */
export async function presignUploadPolicy(config: StorageConfig, key: string, mimeType: string, expiresIn = 900): Promise<PresignedPost> {
    const client = getS3Client(config);
    // 用配置值而不是 relayLimitBytes：中转通道的 64MB 是给 Node 内存兜底的，直传不经过 Node。
    // 取错上限会让 maxFileSizeMb>64 的存储上 mode=post（推荐通道）在 64MB 就被桶拒绝，
    // 而同一份配置下 PUT 直传 + 登记能正常收到 200MB —— 两条直传通道口径不一致。
    const maxBytes = fileSizeLimitBytes(config.maxFileSizeMb);
    const { createPresignedPost } = await import('@aws-sdk/s3-presigned-post');
    const post = await createPresignedPost(client, {
        Bucket: config.bucket,
        Key: key,
        Expires: expiresIn,
        Fields: { 'Content-Type': mimeType || 'application/octet-stream' },
        // 下界取 0：空文件在 PUT 通道与登记侧都是合法输入，policy 不该在这里另立规则
        Conditions: [['content-length-range', 0, maxBytes], { 'Content-Type': mimeType || 'application/octet-stream' }],
    });
    return { url: post.url, fields: post.fields, maxBytes, expiresIn };
}

/** 读取对象元数据（直传登记时校验真实大小用） */
export async function headObject(config: StorageConfig, key: string) {
    const client = getS3Client(config);
    return client.send(new HeadObjectCommand({ Bucket: config.bucket, Key: key }));
}

/**
 * 预签名失败告警：客户端会收到降级结果（url=null 或脱敏 502），但配置类故障必须在服务端留痕，
 * 否则「图全裂了」在日志里查无此事。列表接口一次为整页行各签一次（同一套凭证成片失败），
 * 按 config.id 60 秒节流，坏配置不会刷屏；条目数由 storage_configs 规模决定，不会失控。
 */
const presignWarnedAt = new Map<string, number>();

export function warnPresignFailure(configId: string, key: string, error: unknown): void {
    const now = Date.now();
    if (now - (presignWarnedAt.get(configId) ?? 0) < 60_000) return;
    presignWarnedAt.set(configId, now);
    logger.warn('storage.presign_failed', { configId, key, ...errorLogFields(error) });
}

export async function presignDownload(config: StorageConfig, key: string, options: { filename?: string; expiresIn?: number } = {}): Promise<string> {
    const publicUrl = buildPublicUrl(config, key);
    if (publicUrl) return publicUrl;
    const client = getS3Client(config);
    const command = new GetObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ...(options.filename ? { ResponseContentDisposition: `attachment; filename*=UTF-8''${encodeURIComponent(options.filename)}` } : {}),
    });
    return getSignedUrl(client, command, { expiresIn: options.expiresIn ?? DEFAULT_PRESIGN_EXPIRES });
}

/** 服务端直传（小文件 / 前端无法直连对象存储时的兜底通道） */
export async function putObject(config: StorageConfig, key: string, body: Uint8Array, mimeType: string): Promise<void> {
    // 这一条要把整个正文推给桶（最大 64MB），超时按写入档给；只试一次，
    // 免得挂死的网关带着已缓冲的正文再重来一遍。
    const client = getS3Client(config, { requestTimeoutMs: S3_UPLOAD_REQUEST_TIMEOUT_MS, maxAttempts: 1 });
    await client.send(
        new PutObjectCommand({
            Bucket: config.bucket,
            Key: key,
            Body: body,
            ContentType: mimeType || 'application/octet-stream',
            ContentLength: body.byteLength,
        }),
    );
}

/** 服务端读取对象（私有桶下载代理用） */
export async function getObject(config: StorageConfig, key: string) {
    const client = getS3Client(config);
    return client.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
}

export async function deleteObject(config: StorageConfig, key: string): Promise<void> {
    const client = getS3Client(config);
    await client.send(new DeleteObjectCommand({ Bucket: config.bucket, Key: key }));
}

export interface StorageTestResult {
    ok: boolean;
    message: string;
    latencyMs?: number;
}

/** 连接自检：HeadBucket + ListObjectsV2（各 1 次请求），返回可读结果而不是抛异常 */
export async function testStorageConnection(config: StorageConfig): Promise<StorageTestResult> {
    const started = Date.now();
    try {
        const client = getS3Client(config);
        await client.send(new HeadBucketCommand({ Bucket: config.bucket }));
        await client.send(new ListObjectsV2Command({ Bucket: config.bucket, MaxKeys: 1 }));
        return { ok: true, message: `连接成功，存储桶 ${config.bucket} 可读写`, latencyMs: Date.now() - started };
    } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return { ok: false, message: `连接失败：${detail}`, latencyMs: Date.now() - started };
    }
}

export { DEFAULT_PRESIGN_EXPIRES };
