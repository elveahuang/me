import type { AttachmentsResponse, UploadConfigResponse } from '@commons/contract';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { StorageConfig } from '../db/schema';
import { attachments, attachmentUploads } from '../db/schema';
import type { ApiContext } from '../utils/api-context';
import { db } from '../utils/db';
import { createApiError } from '../utils/errors';
import { createGate } from '../utils/gate';
import { requireUser } from '../utils/guard';
import { errorLogFields, logger } from '../utils/logger';
import { intParam, likePattern } from '../utils/query';
import { rateLimit } from '../utils/rate-limit';
import { streamAttachmentRaw } from '../utils/raw-attachment';
import { readCappedJsonBody, readCappedMultipart } from '../utils/request-body';
import {
    assertFileSize,
    assertRelayPayloadSize,
    assertRelayRequestAllowed,
    assertUserStorageQuota,
    buildObjectKey,
    buildPublicUrl,
    deleteObject,
    headObject,
    isMimeAllowed,
    normalizeAttachmentCategory,
    normalizeMimeType,
    pickStorageConfig,
    presignDownload,
    presignUpload,
    presignUploadPolicy,
    putObject,
    registerAttachmentWithinQuota,
    RELAY_UPLOAD_HARD_LIMIT_MB,
    relayReadLimitBytes,
    reserveUploadLedger,
    resolveStorageConfig,
    resolveStorageConfigMap,
    resolveStoredStorageConfig,
    sanitizeFilename,
    UPLOAD_LEDGER_TTL_MS,
    warnPresignFailure,
} from '../utils/storage';

async function safePresign(config: StorageConfig, key: string): Promise<string | null> {
    try {
        return await presignDownload(config, key);
    } catch (error) {
        warnPresignFailure(config.id, key, error);
        return null;
    }
}

async function presignOr502(config: Awaited<ReturnType<typeof resolveStoredStorageConfig>>, key: string, filename?: string): Promise<string> {
    try {
        return await presignDownload(config, key, filename ? { filename } : {});
    } catch (error) {
        warnPresignFailure(config.id, key, error);
        throw createApiError({ statusCode: 502, statusMessage: '暂时无法生成访问地址，请稍后重试' });
    }
}

function isMissingObject(error: unknown): boolean {
    const e = error as { name?: string; __type?: string; $metadata?: { httpStatusCode?: number } };
    return e?.name === 'NotFound' || e?.__type === 'NotFound' || e?.$metadata?.httpStatusCode === 404;
}

function isHeadUnsupported(error: unknown): boolean {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    return e?.$metadata?.httpStatusCode === 501 || e?.name === 'NotImplemented';
}

type RegistrationRow = Pick<typeof attachments.$inferSelect, 'id' | 'objectKey' | 'filename' | 'mimeType' | 'size' | 'category' | 'createdAt'>;

async function registrationResponse(config: Awaited<ReturnType<typeof resolveStorageConfig>>, row: RegistrationRow) {
    const publicUrl = buildPublicUrl(config, row.objectKey);
    const url = publicUrl ?? (await presignDownload(config, row.objectKey).catch(() => null));
    return {
        id: row.id,
        filename: row.filename,
        mimeType: row.mimeType,
        size: row.size,
        category: row.category,
        createdAt: row.createdAt.toISOString(),
        url,
        isImage: row.mimeType.startsWith('image/'),
    };
}

export async function handleGetAttachmentsUploadConfig(c: ApiContext) {
    await requireUser(c);
    const config = await resolveStorageConfig(null);
    const body: UploadConfigResponse = {
        maxFileSizeMb: config.maxFileSizeMb || 20,
        relayMaxMb: Math.min(config.maxFileSizeMb || 20, RELAY_UPLOAD_HARD_LIMIT_MB),
        allowedMimeTypes: config.allowedMimeTypes ?? [],
    };
    return c.json(body);
}

export async function handleGetAttachments(c: ApiContext) {
    const session = await requireUser(c);
    const rawCat = c.req.query('category');
    const category = rawCat && rawCat !== 'all' ? rawCat : undefined;
    const keyword = (c.req.query('keyword') ?? '').trim();
    const page = intParam(c.req.query('page'), 1, 1, 1e6);
    const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);

    const filters = [eq(attachments.userId, session.user.id)];
    if (category) filters.push(eq(attachments.category, category));
    if (keyword) filters.push(sql`${attachments.filename} ilike ${likePattern(keyword)}`);
    const where = and(...filters);

    const [rows, [totalRow], stats] = await Promise.all([
        db
            .select()
            .from(attachments)
            .where(where)
            .orderBy(desc(attachments.createdAt))
            .limit(pageSize)
            .offset((page - 1) * pageSize),
        db
            .select({ count: sql<number>`count(*)::int` })
            .from(attachments)
            .where(where),
        db
            .select({
                category: attachments.category,
                count: sql<number>`count(*)::int`,
                bytes: sql<number>`coalesce(sum(${attachments.size}), 0)::bigint`,
            })
            .from(attachments)
            .where(eq(attachments.userId, session.user.id))
            .groupBy(attachments.category),
    ]);

    const categoryStats = stats.map((row) => ({
        category: row.category,
        count: row.count,
        bytes: Number(row.bytes),
    }));
    const totalCount = categoryStats.reduce((sum, row) => sum + row.count, 0);
    const totalBytes = categoryStats.reduce((sum, row) => sum + row.bytes, 0);

    const configMap = await resolveStorageConfigMap(rows.map((row) => row.storageConfigId));

    const items = await Promise.all(
        rows.map(async (row) => {
            const config = pickStorageConfig(configMap, row.storageConfigId);
            const publicUrl = config ? buildPublicUrl(config, row.objectKey) : null;
            const url = publicUrl ?? (config ? await safePresign(config, row.objectKey) : null);
            return {
                id: row.id,
                filename: row.filename,
                mimeType: row.mimeType,
                size: row.size,
                category: row.category,
                createdAt: row.createdAt.toISOString(),
                url,
                isImage: row.mimeType.startsWith('image/'),
            };
        }),
    );

    const body: AttachmentsResponse = {
        attachments: items,
        total: totalRow?.count ?? 0,
        page,
        pageSize,
        stats: {
            totalCount,
            totalBytes,
            byCategory: categoryStats,
        },
    };
    return c.json(body);
}

/**
 * 中转上传并发闸门：每个请求最多把 64MB 读进内存，同时 4 个就是 256MB 常驻内存。
 * 每用户限流（30 次/分钟）挡不住短时间内的并发；排队上限与并发数相同，再多的请求直接 503 而不是无限排队。
 */
const relayUploadGate = createGate(4, 20_000, '上传繁忙，请稍后重试');

export async function handlePostAttachments(c: ApiContext) {
    const session = await requireUser(c);
    const limited = await rateLimit(`attach-relay:${session.user.id}`, 30, 60_000);
    if (!limited.ok) {
        throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
    }

    const config = await resolveStorageConfig(null);
    assertRelayRequestAllowed(c.req.header('content-length'), config.maxFileSizeMb);

    const release = await relayUploadGate.acquire();
    try {
        const parts = await readCappedMultipart(c, relayReadLimitBytes(config.maxFileSizeMb));
        const filePart = parts.find((part) => part.name === 'file');
        if (!filePart) {
            throw createApiError({ statusCode: 400, statusMessage: '缺少 file 字段' });
        }
        const categoryPart = parts.find((part) => part.name === 'category');
        const category = normalizeAttachmentCategory(categoryPart?.data.toString('utf-8'));

        const filename = sanitizeFilename(filePart.filename || 'file');
        const mimeType = normalizeMimeType(filePart.type);
        const size = filePart.data.length;

        assertRelayPayloadSize(size, config.maxFileSizeMb);
        if (!isMimeAllowed(config, mimeType)) {
            throw createApiError({ statusCode: 400, statusMessage: `该存储不允许上传 ${mimeType} 类型文件` });
        }
        if (!config.accessKeyId || !config.secretAccessKey) {
            throw createApiError({ statusCode: 503, statusMessage: '对象存储缺少访问密钥，请在管理后台补全配置' });
        }
        await assertUserStorageQuota(session.user.id, size);

        const objectKey = buildObjectKey(config, filename, category);
        try {
            await putObject(config, objectKey, filePart.data, mimeType);
        } catch (error) {
            logger.error('attachments.storage_upload_failed', { objectKey, ...errorLogFields(error) });
            throw createApiError({ statusCode: 502, statusMessage: '对象存储上传失败，请检查存储配置或稍后重试' });
        }

        const id = crypto.randomUUID();
        let registered: Awaited<ReturnType<typeof registerAttachmentWithinQuota>>;
        try {
            registered = await registerAttachmentWithinQuota({
                id,
                userId: session.user.id,
                storageConfigId: config.id,
                objectKey,
                filename,
                mimeType,
                size,
                category,
            });
        } catch (error) {
            await deleteObject(config, objectKey).catch((cleanupError) =>
                logger.warn('attachments.cleanup_failed_upload_object', { objectKey, ...errorLogFields(cleanupError) }),
            );
            throw error;
        }

        const publicUrl = buildPublicUrl(config, objectKey);
        const url = publicUrl ?? (await safePresign(config, objectKey));

        return c.json({
            id: registered.id,
            filename,
            mimeType,
            size,
            category,
            createdAt: new Date().toISOString(),
            url,
            isImage: mimeType.startsWith('image/'),
        });
    } finally {
        release();
    }
}

async function setUploadLedgerStatus(userId: string, objectKey: string, status: 'completed' | 'abandoned'): Promise<void> {
    await db
        .update(attachmentUploads)
        .set({ status, ...(status === 'completed' ? { completedAt: new Date() } : {}), updatedAt: new Date() })
        .where(and(eq(attachmentUploads.userId, userId), eq(attachmentUploads.objectKey, objectKey), eq(attachmentUploads.status, 'pending')));
}

/**
 * 签发预签名直传地址。每次签发都会在台账里登记一行并按声明大小预留配额：
 * 地址一旦签发，客户端就能直接往桶里写数据，不预留的话「只签发、不登记」就能绕过配额把桶写满。
 */
export async function handlePostAttachmentsPresign(c: ApiContext) {
    const session = await requireUser(c);
    const limited = await rateLimit(`attach-presign:${session.user.id}`, 30, 60_000);
    if (!limited.ok) {
        throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
    }
    const body = (await readCappedJsonBody<Record<string, unknown>>(c)) ?? {};
    const filename = sanitizeFilename(String(body?.filename ?? 'file'));
    const mimeType = normalizeMimeType(body?.mimeType);
    const category = normalizeAttachmentCategory(body?.category);
    // 声明大小必填：台账按它预留配额，缺失或非法就直接拒绝
    const declaredSize = Number(body?.size);
    if (!Number.isInteger(declaredSize) || declaredSize < 0) {
        throw createApiError({ statusCode: 400, statusMessage: 'size 必填且必须是非负整数（字节数）' });
    }
    const mode = body?.mode === 'put' ? 'put' : 'post';

    const config = await resolveStorageConfig(null);
    if (declaredSize > 0) assertFileSize(config, declaredSize);
    if (!isMimeAllowed(config, mimeType)) {
        throw createApiError({ statusCode: 400, statusMessage: `该存储不允许上传 ${mimeType} 类型文件` });
    }

    const objectKey = buildObjectKey(config, filename, category);
    await reserveUploadLedger({
        id: crypto.randomUUID(),
        userId: session.user.id,
        storageConfigId: config.id,
        objectKey,
        filename,
        mimeType,
        category,
        declaredSize,
        status: 'pending',
        expiresAt: new Date(Date.now() + UPLOAD_LEDGER_TTL_MS),
    });

    try {
        // 默认走 POST policy：它带 content-length-range，对象存储会在写入前拒绝超限上传；
        // PUT 预签名做不到这一点（只能等登记时再删），只在客户端明确要求时才签发
        if (mode === 'put') {
            const uploadUrl = await presignUpload(config, objectKey, mimeType);
            return c.json({ mode: 'put', uploadUrl, objectKey, expiresIn: 900, maxFileSizeMb: config.maxFileSizeMb });
        }
        const post = await presignUploadPolicy(config, objectKey, mimeType);
        return c.json({ mode: 'post', ...post, objectKey, maxFileSizeMb: config.maxFileSizeMb });
    } catch (error) {
        // 地址没签出来，预留的配额要立刻还回去
        await setUploadLedgerStatus(session.user.id, objectKey, 'abandoned').catch(() => undefined);
        warnPresignFailure(config.id, objectKey, error);
        throw createApiError({ statusCode: 502, statusMessage: '暂时无法生成上传地址，请稍后重试' });
    }
}

export async function handlePostAttachmentsComplete(c: ApiContext) {
    const session = await requireUser(c);
    const limited = await rateLimit(`attach-complete:${session.user.id}`, 60, 60_000);
    if (!limited.ok) {
        throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
    }
    const body = (await readCappedJsonBody<Record<string, unknown>>(c)) ?? {};

    const objectKey = String(body.objectKey ?? '').trim();
    if (!objectKey) throw createApiError({ statusCode: 400, statusMessage: 'objectKey 必填' });
    if (objectKey.length > 512) throw createApiError({ statusCode: 400, statusMessage: 'objectKey 过长' });

    // 登记过的对象重放 complete（响应丢失后的重试）直接幂等返回
    const [existing] = await db
        .select()
        .from(attachments)
        .where(and(eq(attachments.userId, session.user.id), eq(attachments.objectKey, objectKey)))
        .limit(1);
    if (existing) {
        const existingConfig = await resolveStoredStorageConfig(existing.storageConfigId);
        return c.json(await registrationResponse(existingConfig, existing));
    }

    // 只认台账里属于当前用户、仍在有效期内的预签名记录：objectKey 由服务端在签发时生成，
    // 此前只校验「前缀对得上」，任何知道 key 规则的人都能把别的途径写进桶里的对象登记到自己名下
    const [ledger] = await db
        .select()
        .from(attachmentUploads)
        .where(and(eq(attachmentUploads.userId, session.user.id), eq(attachmentUploads.objectKey, objectKey)))
        .limit(1);
    if (!ledger || ledger.status !== 'pending') {
        throw createApiError({ statusCode: 404, statusMessage: '上传记录不存在或已完成，请重新发起上传' });
    }
    if (ledger.expiresAt.getTime() <= Date.now()) {
        throw createApiError({ statusCode: 400, statusMessage: '上传记录已过期，请重新发起上传' });
    }
    const config = await resolveStoredStorageConfig(ledger.storageConfigId);
    const filename = ledger.filename;
    const category = ledger.category;

    let actualSize = ledger.declaredSize;
    let actualMime = ledger.mimeType;
    try {
        const head = await headObject(config, objectKey);
        const contentLength = Number(head.ContentLength ?? 0);
        if (contentLength > 0) actualSize = contentLength;
        if (typeof head.ContentType === 'string' && head.ContentType) actualMime = normalizeMimeType(head.ContentType, actualMime);
    } catch (error) {
        if (isMissingObject(error)) {
            throw createApiError({ statusCode: 400, statusMessage: '对象不存在或尚未上传完成，无法登记' });
        }
        if (!isHeadUnsupported(error)) {
            throw createApiError({ statusCode: 502, statusMessage: '无法校验对象真实大小，请稍后重试登记' });
        }
    }

    // PUT 预签名地址无法限制体积，超限对象只能在这里发现：立即删除并作废台账记录
    if (actualSize > 0) {
        try {
            assertFileSize(config, actualSize);
        } catch (error) {
            await setUploadLedgerStatus(session.user.id, objectKey, 'abandoned').catch(() => undefined);
            await deleteObject(config, objectKey).catch((cleanupError) =>
                logger.warn('attachments.cleanup_oversized_object_failed', { objectKey, ...errorLogFields(cleanupError) }),
            );
            throw error;
        }
    }

    const id = crypto.randomUUID();
    let registered: Awaited<ReturnType<typeof registerAttachmentWithinQuota>>;
    try {
        registered = await registerAttachmentWithinQuota({
            id,
            userId: session.user.id,
            storageConfigId: ledger.storageConfigId,
            objectKey,
            filename,
            mimeType: actualMime,
            size: actualSize,
            category,
        });
    } catch (error) {
        // 只有「容量超限」才删对象：那是用户侧必须撤销的上传。
        // 数据库抖动之类的失败不能删——客户端重试 complete 时对象已经不在了，只能从头再传一遍
        if ((error as { statusCode?: number }).statusCode === 413) {
            await setUploadLedgerStatus(session.user.id, objectKey, 'abandoned').catch(() => undefined);
            await deleteObject(config, objectKey).catch((cleanupError) =>
                logger.warn('attachments.cleanup_rejected_object_failed', { objectKey, ...errorLogFields(cleanupError) }),
            );
        }
        throw error;
    }

    await setUploadLedgerStatus(session.user.id, objectKey, 'completed').catch((error) => {
        // 台账没标成完成只会让预留配额晚一点释放（到期由清理任务回收），不影响已登记的附件
        logger.warn('attachments.upload_ledger_update_failed', { objectKey, ...errorLogFields(error) });
    });

    if (registered.duplicateOf) {
        return c.json(await registrationResponse(config, registered.duplicateOf));
    }

    return c.json(
        await registrationResponse(config, {
            id: registered.id,
            objectKey,
            filename,
            mimeType: actualMime,
            size: actualSize,
            category,
            createdAt: new Date(),
        }),
    );
}

export async function handlePostAttachmentsChatParts(c: ApiContext) {
    const session = await requireUser(c);
    const body = await readCappedJsonBody<{ ids?: unknown }>(c);
    const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.map((v) => String(v)).filter(Boolean))].slice(0, 10) : [];
    if (!ids.length) {
        return c.json({ parts: [] });
    }

    const rows = await db
        .select()
        .from(attachments)
        .where(and(eq(attachments.userId, session.user.id), inArray(attachments.id, ids)));
    const byId = new Map(rows.map((row) => [row.id, row]));
    const configMap = await resolveStorageConfigMap(rows.map((row) => row.storageConfigId));

    const parts = ids
        .map((id) => byId.get(id))
        .filter((row): row is NonNullable<typeof row> => Boolean(row))
        .map((row) => {
            const config = pickStorageConfig(configMap, row.storageConfigId);
            const publicUrl = config ? buildPublicUrl(config, row.objectKey) : null;
            const mediaType = row.mimeType || 'application/octet-stream';
            // TanStack AI UIMessage 媒体 part：图片用 image，其余文档类用 document；
            // metadata 保留原文件名与附件 id，供前端渲染下载/预览与历史附件归属校验。
            return {
                type: mediaType.startsWith('image/') ? ('image' as const) : ('document' as const),
                source: {
                    type: 'url' as const,
                    value: publicUrl ?? `/api/attachments/${row.id}/raw`,
                    mimeType: mediaType,
                },
                metadata: { filename: row.filename, attachmentId: row.id },
            };
        });

    return c.json({ parts });
}

export async function handleGetAttachmentsIdRaw(c: ApiContext) {
    const id = c.req.param('id');
    return streamAttachmentRaw(c.req.raw, id);
}

export async function handleGetAttachmentsIdUrl(c: ApiContext) {
    const session = await requireUser(c);
    const id = c.req.param('id');
    const rawDownload = c.req.query('download');
    const download = rawDownload === '1' || rawDownload === 'true';

    const [row] = await db
        .select()
        .from(attachments)
        .where(and(eq(attachments.id, id), eq(attachments.userId, session.user.id)));
    if (!row) {
        throw createApiError({ statusCode: 404, statusMessage: '附件不存在' });
    }

    const config = await resolveStoredStorageConfig(row.storageConfigId);
    if (download) {
        const publicUrl = buildPublicUrl(config, row.objectKey);
        if (publicUrl) {
            return c.json({ url: `/api/attachments/${row.id}/raw`, expiresIn: null, filename: row.filename });
        }
        return c.json({ url: await presignOr502(config, row.objectKey, row.filename), expiresIn: 3600, filename: row.filename });
    }

    const url = buildPublicUrl(config, row.objectKey) || (await presignOr502(config, row.objectKey));
    return c.json({ url, expiresIn: 3600, filename: row.filename });
}

export async function handleDeleteAttachmentsId(c: ApiContext) {
    const session = await requireUser(c);
    const limited = await rateLimit(`attach-delete:${session.user.id}`, 60, 60_000);
    if (!limited.ok) {
        throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
    }
    const id = c.req.param('id');

    const [row] = await db
        .select()
        .from(attachments)
        .where(and(eq(attachments.id, id), eq(attachments.userId, session.user.id)));
    if (!row) {
        throw createApiError({ statusCode: 404, statusMessage: '附件不存在' });
    }

    try {
        const config = await resolveStoredStorageConfig(row.storageConfigId);
        await deleteObject(config, row.objectKey);
    } catch (error) {
        logger.warn('attachments.storage_delete_failed_metadata_only', { attachmentId: id, ...errorLogFields(error) });
    }

    await db.delete(attachments).where(eq(attachments.id, id));
    return c.json({ ok: true });
}
