import type { AttachmentsResponse, UploadConfigResponse } from '@commons/contract';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { StorageConfig } from '../db/schema';
import { attachments } from '../db/schema';
import type { ApiRouteMap } from '../utils/api-context';
import { db } from '../utils/db';
import { createApiError } from '../utils/errors';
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
    resolveStorageConfig,
    resolveStorageConfigMap,
    resolveStoredStorageConfig,
    sanitizeFilename,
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

export const attachmentRoutes: ApiRouteMap = {
    'GET /api/attachments/upload-config': async (c) => {
        await requireUser(c);
        const config = await resolveStorageConfig(null);
        const body: UploadConfigResponse = {
            maxFileSizeMb: config.maxFileSizeMb || 20,
            relayMaxMb: Math.min(config.maxFileSizeMb || 20, RELAY_UPLOAD_HARD_LIMIT_MB),
            allowedMimeTypes: config.allowedMimeTypes ?? [],
        };
        return c.json(body);
    },
    'GET /api/attachments': async (c) => {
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
    },
    'POST /api/attachments': async (c) => {
        const session = await requireUser(c);
        const limited = await rateLimit(`attach-relay:${session.user.id}`, 30, 60_000);
        if (!limited.ok) {
            throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
        }

        const config = await resolveStorageConfig(null);
        assertRelayRequestAllowed(c.req.header('content-length'), config.maxFileSizeMb);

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
    },
    'POST /api/attachments/presign': async (c) => {
        await requireUser(c);
        const body = (await readCappedJsonBody<Record<string, unknown>>(c)) ?? {};
        const filename = sanitizeFilename(String(body?.filename ?? 'file'));
        const mimeType = normalizeMimeType(body?.mimeType);
        const category = normalizeAttachmentCategory(body?.category);
        const size = Number(body?.size) || 0;
        const mode = body?.mode === 'post' ? 'post' : 'put';

        const config = await resolveStorageConfig(null);
        if (size > 0) assertFileSize(config, size);
        if (!isMimeAllowed(config, mimeType)) {
            throw createApiError({ statusCode: 400, statusMessage: `该存储不允许上传 ${mimeType} 类型文件` });
        }

        const objectKey = buildObjectKey(config, filename, category);
        if (mode === 'post') {
            const post = await presignUploadPolicy(config, objectKey, mimeType);
            return c.json({ mode: 'post', ...post, objectKey, maxFileSizeMb: config.maxFileSizeMb });
        }

        const uploadUrl = await presignUpload(config, objectKey, mimeType);
        return c.json({ mode: 'put', uploadUrl, objectKey, expiresIn: 900, maxFileSizeMb: config.maxFileSizeMb });
    },
    'POST /api/attachments/complete': async (c) => {
        const session = await requireUser(c);
        const limited = await rateLimit(`attach-complete:${session.user.id}`, 60, 60_000);
        if (!limited.ok) {
            throw createApiError({ statusCode: 429, statusMessage: `请求过于频繁，请 ${limited.retryAfterSec} 秒后再试` });
        }
        const body = (await readCappedJsonBody<Record<string, unknown>>(c)) ?? {};

        const objectKey = String(body.objectKey ?? '').trim();
        if (!objectKey) throw createApiError({ statusCode: 400, statusMessage: 'objectKey 必填' });
        if (objectKey.length > 512) throw createApiError({ statusCode: 400, statusMessage: 'objectKey 过长' });

        const declaredSize = Number(body.size);
        const size = Number.isInteger(declaredSize) && declaredSize > 0 ? declaredSize : 0;
        const filename = sanitizeFilename(String(body.filename ?? 'file'));
        const mimeType = normalizeMimeType(body.mimeType);
        const category = normalizeAttachmentCategory(body.category);

        const config = await resolveStorageConfig(null);
        const prefix = (config.prefix || 'uploads').replace(/^\/+|\/+$/g, '');
        if (!objectKey.startsWith(`${prefix}/`)) {
            throw createApiError({ statusCode: 400, statusMessage: 'objectKey 不属于当前存储配置的目录' });
        }
        if (objectKey.includes('..')) {
            throw createApiError({ statusCode: 400, statusMessage: 'objectKey 非法' });
        }
        if (size > 0) assertFileSize(config, size);
        if (!isMimeAllowed(config, mimeType)) {
            throw createApiError({ statusCode: 400, statusMessage: `该存储不允许上传 ${mimeType} 类型文件` });
        }

        let actualSize = size;
        let actualMime = mimeType;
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

        if (actualSize > 0) {
            try {
                assertFileSize(config, actualSize);
            } catch (error) {
                try {
                    await deleteObject(config, objectKey);
                } catch (cleanupError) {
                    logger.warn('attachments.cleanup_oversized_object_failed', { objectKey, ...errorLogFields(cleanupError) });
                }
                throw error;
            }
        }

        const [existing] = await db
            .select()
            .from(attachments)
            .where(and(eq(attachments.userId, session.user.id), eq(attachments.objectKey, objectKey)))
            .limit(1);
        if (existing) {
            return c.json(await registrationResponse(config, existing));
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
                mimeType: actualMime,
                size: actualSize,
                category,
            });
        } catch (error) {
            try {
                await deleteObject(config, objectKey);
            } catch (cleanupError) {
                logger.warn('attachments.cleanup_rejected_object_failed', { objectKey, ...errorLogFields(cleanupError) });
            }
            throw error;
        }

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
    },
    'POST /api/attachments/chat-parts': async (c) => {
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
                return {
                    type: 'file' as const,
                    mediaType: row.mimeType || 'application/octet-stream',
                    filename: row.filename,
                    url: publicUrl ?? `/api/attachments/${row.id}/raw`,
                    attachmentId: row.id,
                };
            });

        return c.json({ parts });
    },
    'GET /api/attachments/:id/raw': async (c) => {
        const id = c.req.param('id');
        return streamAttachmentRaw(c.req.raw, id);
    },
    'GET /api/attachments/:id/url': async (c) => {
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
    },
    'DELETE /api/attachments/:id': async (c) => {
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
    },
};
