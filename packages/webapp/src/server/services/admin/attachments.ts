import { and, desc, eq, sql } from 'drizzle-orm';
import { attachments, storageConfigs, user } from '../../db/schema';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { errorLogFields, logger } from '../../utils/logger';
import { intParam, likePattern } from '../../utils/query';
import { buildPublicUrl, deleteObject, resolveStorageConfig, resolveStoredStorageConfig } from '../../utils/storage';

export async function handleGetAdminAttachments(c: ApiContext) {
    await requireAdmin(c);
    const keyword = (c.req.query('keyword') ?? '').trim();
    const rawCat = c.req.query('category');
    const category = rawCat && rawCat !== 'all' ? rawCat : '';
    const userId = c.req.query('userId') ?? '';
    const page = intParam(c.req.query('page'), 1, 1, 1e6);
    const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);

    const filters = [];
    if (keyword) filters.push(sql`(${attachments.filename} ilike ${likePattern(keyword)} or ${user.email} ilike ${likePattern(keyword)})`);
    if (category) filters.push(eq(attachments.category, category));
    if (userId) filters.push(eq(attachments.userId, userId));
    const where = filters.length ? and(...filters) : undefined;

    const [rows, [totalRow]] = await Promise.all([
        db
            .select({
                id: attachments.id,
                filename: attachments.filename,
                mimeType: attachments.mimeType,
                size: attachments.size,
                category: attachments.category,
                createdAt: attachments.createdAt,
                userId: attachments.userId,
                userName: user.name,
                userEmail: user.email,
                objectKey: attachments.objectKey,
                storageConfigId: attachments.storageConfigId,
                storageName: storageConfigs.name,
                storageEndpoint: storageConfigs.endpoint,
                storageBucket: storageConfigs.bucket,
                publicBaseUrl: storageConfigs.publicBaseUrl,
                forcePathStyle: storageConfigs.forcePathStyle,
            })
            .from(attachments)
            .innerJoin(user, eq(user.id, attachments.userId))
            .leftJoin(storageConfigs, eq(storageConfigs.id, attachments.storageConfigId))
            .where(where)
            .orderBy(desc(attachments.createdAt))
            .limit(pageSize)
            .offset((page - 1) * pageSize),
        db
            .select({ count: sql<number>`count(*)::int`, bytes: sql<number>`coalesce(sum(${attachments.size}), 0)::bigint` })
            .from(attachments)
            .innerJoin(user, eq(user.id, attachments.userId))
            .where(where),
    ]);

    const items = rows.map((row) => ({
        id: row.id,
        filename: row.filename,
        mimeType: row.mimeType,
        size: row.size,
        category: row.category,
        createdAt: row.createdAt,
        userId: row.userId,
        userName: row.userName,
        userEmail: row.userEmail,
        objectKey: row.objectKey,
        storageName: row.storageName ?? '—',
        isImage: row.mimeType.startsWith('image/'),
        url: row.publicBaseUrl
            ? buildPublicUrl(
                  {
                      publicBaseUrl: row.publicBaseUrl,
                      endpoint: row.storageEndpoint ?? '',
                      bucket: row.storageBucket ?? '',
                      forcePathStyle: row.forcePathStyle ?? true,
                  },
                  row.objectKey,
              )
            : null,
    }));

    return c.json({
        items,
        total: totalRow?.count ?? 0,
        totalBytes: Number(totalRow?.bytes ?? 0),
        page,
        pageSize,
    });
}

export async function handleDeleteAdminAttachmentsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const [row] = await db.select().from(attachments).where(eq(attachments.id, id));
    if (!row) throw createApiError({ statusCode: 404, statusMessage: '附件不存在' });

    let storageDeleted = true;
    let storageError = '';
    try {
        if (row.storageConfigId) {
            const config = await resolveStoredStorageConfig(row.storageConfigId);
            await deleteObject(config, row.objectKey);
        } else {
            const config = await resolveStorageConfig(null);
            await deleteObject(config, row.objectKey);
        }
    } catch (error) {
        storageDeleted = false;
        logger.error('admin_storage.attachment_storage_delete_failed', { attachmentId: id, ...errorLogFields(error) });
        const detail = (error instanceof Error ? error.message : String(error)).replace(/\s+/g, ' ').trim();
        storageError = detail.slice(0, 200);
    }

    await db.delete(attachments).where(eq(attachments.id, id));
    return c.json({ ok: true, storageDeleted, ...(storageError ? { storageError } : {}) });
}
