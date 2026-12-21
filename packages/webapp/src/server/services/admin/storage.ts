import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { attachments, attachmentUploads, storageConfigs } from '../../db/schema';
import { normalizeAdminBoolean } from '../../utils/admin-boolean';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { errorLogFields, logger } from '../../utils/logger';
import { readOptionalJsonBody } from '../../utils/request-body';
import {
    deleteStorageObjectsByKeys,
    invalidateStorageConfigCache,
    MAX_FILE_SIZE_MB_LIMIT,
    normalizePublicBaseUrl,
    normalizeStorageEndpoint,
    sanitizeStorageConfig,
    testStorageConnection,
} from '../../utils/storage';

const STORAGE_STRING_FIELDS = ['name', 'provider', 'region', 'bucket', 'accessKeyId', 'publicBaseUrl', 'prefix'] as const;
const STORAGE_BOOLEAN_FIELDS = ['forcePathStyle', 'enabled', 'isDefault'] as const;
const SECRET_PLACEHOLDER = '********';

type StoragePatch = Partial<typeof storageConfigs.$inferInsert>;

function buildStoragePatch(body: Record<string, unknown>): StoragePatch {
    const patch: StoragePatch = {};
    for (const key of STORAGE_STRING_FIELDS) {
        if (body[key] === undefined) continue;
        if (key === 'publicBaseUrl') {
            patch.publicBaseUrl = normalizePublicBaseUrl(body.publicBaseUrl);
            continue;
        }
        const value = body[key] === null ? '' : String(body[key]);
        if (key === 'prefix') patch.prefix = value.replace(/^\/+|\/+$/g, '') || 'uploads';
        else patch[key] = value;
    }
    if (body.endpoint !== undefined) patch.endpoint = normalizeStorageEndpoint(body.endpoint);
    for (const key of STORAGE_BOOLEAN_FIELDS) {
        if (body[key] !== undefined) patch[key] = normalizeAdminBoolean(body[key], key, false);
    }
    if (body.allowedMimeTypes !== undefined) {
        patch.allowedMimeTypes = Array.isArray(body.allowedMimeTypes) ? body.allowedMimeTypes.map((v: unknown) => String(v)).filter(Boolean) : [];
    }
    if (body.maxFileSizeMb !== undefined) {
        const size = Number(body.maxFileSizeMb);
        patch.maxFileSizeMb = Number.isFinite(size) && size > 0 ? Math.min(Math.round(size), MAX_FILE_SIZE_MB_LIMIT) : 20;
    }
    if (typeof body.secretAccessKey === 'string' && body.secretAccessKey && body.secretAccessKey !== SECRET_PLACEHOLDER) {
        patch.secretAccessKey = body.secretAccessKey;
    }
    return patch;
}

export async function handleGetAdminStorage(c: ApiContext) {
    await requireAdmin(c);
    const [rows, usage] = await Promise.all([
        db.select().from(storageConfigs).orderBy(desc(storageConfigs.isDefault), desc(storageConfigs.createdAt)),
        db
            .select({
                storageConfigId: attachments.storageConfigId,
                count: sql<number>`count(*)::int`,
                bytes: sql<number>`coalesce(sum(${attachments.size}), 0)::bigint`,
            })
            .from(attachments)
            .groupBy(attachments.storageConfigId),
    ]);
    const usageMap = new Map(usage.map((row) => [row.storageConfigId ?? '', { count: row.count, bytes: Number(row.bytes) }]));

    return c.json(
        rows.map((row) => ({
            ...sanitizeStorageConfig(row),
            attachmentCount: usageMap.get(row.id)?.count ?? 0,
            attachmentBytes: usageMap.get(row.id)?.bytes ?? 0,
        })),
    );
}

export async function handlePostAdminStorage(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const patch = buildStoragePatch(body);
    const name = String(patch.name ?? '').trim();
    const bucket = String(patch.bucket ?? '').trim();
    if (!name) throw createApiError({ statusCode: 400, statusMessage: 'name 必填' });
    if (!bucket) throw createApiError({ statusCode: 400, statusMessage: 'bucket 必填' });
    if (!patch.endpoint) throw createApiError({ statusCode: 400, statusMessage: 'endpoint 必填' });

    const id = crypto.randomUUID();
    const isDefault = patch.isDefault === true;
    const values: typeof storageConfigs.$inferInsert = {
        id,
        name,
        provider: patch.provider || 's3',
        endpoint: patch.endpoint,
        region: patch.region || 'us-east-1',
        bucket,
        accessKeyId: patch.accessKeyId ?? '',
        secretAccessKey: patch.secretAccessKey ?? '',
        forcePathStyle: patch.forcePathStyle ?? true,
        publicBaseUrl: patch.publicBaseUrl ?? '',
        prefix: patch.prefix || 'uploads',
        maxFileSizeMb: patch.maxFileSizeMb ?? 20,
        allowedMimeTypes: patch.allowedMimeTypes ?? [],
        enabled: patch.enabled ?? true,
        isDefault,
    };

    const row = await db.transaction(async (tx) => {
        if (isDefault) await tx.update(storageConfigs).set({ isDefault: false, updatedAt: new Date() }).where(eq(storageConfigs.isDefault, true));
        const [inserted] = await tx.insert(storageConfigs).values(values).returning();
        return inserted;
    });
    invalidateStorageConfigCache();
    if (!row) throw createApiError({ statusCode: 500, statusMessage: '存储配置创建失败' });
    return c.json(sanitizeStorageConfig(row));
}

export async function handleGetAdminStorageId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const [row] = await db.select().from(storageConfigs).where(eq(storageConfigs.id, id));
    if (!row) throw createApiError({ statusCode: 404, statusMessage: '存储配置不存在' });
    return c.json(sanitizeStorageConfig(row));
}

export async function handlePatchAdminStorageId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const body = await readOptionalJsonBody(c);

    const [existing] = await db.select().from(storageConfigs).where(eq(storageConfigs.id, id));
    if (!existing) throw createApiError({ statusCode: 404, statusMessage: '存储配置不存在' });

    const patch: StoragePatch = { updatedAt: new Date(), ...buildStoragePatch(body) };

    if (patch.name !== undefined && !patch.name.trim()) {
        throw createApiError({ statusCode: 400, statusMessage: 'name 不能为空' });
    }
    if (patch.bucket !== undefined && !patch.bucket.trim()) {
        throw createApiError({ statusCode: 400, statusMessage: 'bucket 不能为空' });
    }

    // 已有附件的对象落在这个配置当前的 endpoint / bucket / prefix 下：改动任何一项都会让历史附件
    // 全部无法访问（读错桶），删除附件时还会拿新配置去删另一个桶里的同名对象。要迁移就新建配置再切默认存储。
    const relocating = (['endpoint', 'bucket', 'prefix'] as const).filter((key) => patch[key] !== undefined);
    if (relocating.length) {
        const changed = relocating.some((key) => String(patch[key]) !== existing[key]);
        if (changed) {
            const [used] = await db.select({ id: attachments.id }).from(attachments).where(eq(attachments.storageConfigId, id)).limit(1);
            if (used) {
                throw createApiError({
                    statusCode: 409,
                    statusMessage: '该存储下仍有附件，不能修改 endpoint / bucket / prefix（历史附件会无法访问）；请新建配置并切换默认存储',
                });
            }
        }
    }

    const row = await db.transaction(async (tx) => {
        if (patch.isDefault === true) {
            await tx.update(storageConfigs).set({ isDefault: false, updatedAt: new Date() }).where(ne(storageConfigs.id, id));
        }
        const [updated] = await tx.update(storageConfigs).set(patch).where(eq(storageConfigs.id, id)).returning();
        return updated;
    });
    invalidateStorageConfigCache();

    if (!row) throw createApiError({ statusCode: 404, statusMessage: '存储配置不存在' });
    return c.json(sanitizeStorageConfig(row));
}

export async function handleDeleteAdminStorageId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const rawForce = c.req.query('force');
    const force = rawForce === '1' || rawForce === 'true';

    const [locked] = await db.select().from(storageConfigs).where(eq(storageConfigs.id, id));
    if (!locked) throw createApiError({ statusCode: 404, statusMessage: '存储配置不存在' });
    if (locked.isDefault) {
        throw createApiError({ statusCode: 409, statusMessage: '默认存储不可删除，请先将其他配置设为默认' });
    }
    const used = await db.select({ id: attachments.id }).from(attachments).where(eq(attachments.storageConfigId, id)).limit(1);
    if (used.length && !force) {
        throw createApiError({ statusCode: 409, statusMessage: '该存储下仍有附件，请先清理附件或使用强制删除' });
    }

    let purgedObjects = 0;
    const purgeKeys = async (keys: string[]) => {
        if (!keys.length) return;
        const purged = await deleteStorageObjectsByKeys(locked, keys);
        purgedObjects += purged.deletedCount;
    };
    if (force) {
        // 只删除该存储配置下已登记的附件对象及待完成预签名台账对象，再删除元数据与配置：
        // 避免按 bucket/prefix 清空误删同桶其他配置的对象，也避免删除配置后因 ON DELETE SET NULL 留下永久孤儿对象
        try {
            const [rows, pendingRows] = await Promise.all([
                db.select({ objectKey: attachments.objectKey }).from(attachments).where(eq(attachments.storageConfigId, id)),
                db
                    .select({ objectKey: attachmentUploads.objectKey })
                    .from(attachmentUploads)
                    .where(and(eq(attachmentUploads.storageConfigId, id), eq(attachmentUploads.status, 'pending'))),
            ]);
            await purgeKeys([...rows.map((row) => row.objectKey), ...pendingRows.map((row) => row.objectKey)]);
        } catch (error) {
            logger.error('admin_storage.purge_objects_failed', { storageConfigId: id, ...errorLogFields(error) });
            throw createApiError({ statusCode: 502, statusMessage: '清理对象存储数据失败，已中止删除配置' });
        }
    }

    await db.transaction(async (tx) => {
        const [current] = await tx.select().from(storageConfigs).where(eq(storageConfigs.id, id)).for('update');
        if (!current) throw createApiError({ statusCode: 404, statusMessage: '存储配置不存在' });
        // 事务内重查：预检查与事务之间可能有并发上传/登记，force 删除也不能漏删新登记的行，
        // 非 force 则必须因为新出现的附件中止删除
        const [remaining, remainingPending] = await Promise.all([
            tx.select({ id: attachments.id, objectKey: attachments.objectKey }).from(attachments).where(eq(attachments.storageConfigId, id)),
            tx
                .select({ id: attachmentUploads.id, objectKey: attachmentUploads.objectKey })
                .from(attachmentUploads)
                .where(and(eq(attachmentUploads.storageConfigId, id), eq(attachmentUploads.status, 'pending'))),
        ]);
        if (remaining.length && !force) {
            throw createApiError({ statusCode: 409, statusMessage: '该存储下仍有附件，请先清理附件或使用强制删除' });
        }
        if (remaining.length || remainingPending.length) {
            try {
                await purgeKeys([...remaining.map((row) => row.objectKey), ...remainingPending.map((row) => row.objectKey)]);
            } catch (error) {
                logger.error('admin_storage.purge_objects_race_failed', { storageConfigId: id, ...errorLogFields(error) });
                throw createApiError({ statusCode: 502, statusMessage: '清理对象存储数据失败，已中止删除配置' });
            }
            if (remaining.length) await tx.delete(attachments).where(eq(attachments.storageConfigId, id));
            if (remainingPending.length) {
                await tx.delete(attachmentUploads).where(and(eq(attachmentUploads.storageConfigId, id), eq(attachmentUploads.status, 'pending')));
            }
        }
        await tx.delete(storageConfigs).where(eq(storageConfigs.id, id));
    });
    invalidateStorageConfigCache();
    return c.json({ ok: true, purgedObjects });
}

export async function handlePostAdminStorageIdTest(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const body = await readOptionalJsonBody(c);

    const [row] = await db.select().from(storageConfigs).where(eq(storageConfigs.id, id));
    if (!row) throw createApiError({ statusCode: 404, statusMessage: '存储配置不存在' });

    const candidate = {
        ...row,
        endpoint: body.endpoint !== undefined ? normalizeStorageEndpoint(body.endpoint) : row.endpoint,
        region: body.region ? String(body.region) : row.region,
        bucket: body.bucket ? String(body.bucket) : row.bucket,
        accessKeyId: body.accessKeyId ? String(body.accessKeyId) : row.accessKeyId,
        secretAccessKey: body.secretAccessKey && body.secretAccessKey !== SECRET_PLACEHOLDER ? String(body.secretAccessKey) : row.secretAccessKey,
        forcePathStyle: normalizeAdminBoolean(body.forcePathStyle, 'forcePathStyle', row.forcePathStyle),
    };

    if (!candidate.accessKeyId || !candidate.secretAccessKey) {
        return c.json({ ok: false, message: '缺少 Access Key / Secret Key，无法测试连接' });
    }
    return c.json(await testStorageConnection(candidate));
}
