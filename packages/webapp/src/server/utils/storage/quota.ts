import { and, eq, gt, inArray, lt, lte, ne, sql } from 'drizzle-orm';
import { attachments, attachmentUploads, type StorageConfig } from '../../db/schema';
import { db } from '../db';
import { createApiError as createError } from '../errors';
import { errorLogFields, logger } from '../logger';
import { deleteObject, deleteStorageObjectsByKeys } from './client';
import { resolveStoredStorageConfig } from './config';
import { checkUserStorageQuota, UPLOAD_LEDGER_TTL_MS, USER_STORAGE_QUOTA_BYTES } from './policy';

export { UPLOAD_LEDGER_TTL_MS, USER_STORAGE_QUOTA_BYTES };

/**
 * 累计容量闸门的**预检**：只读不求锁，用于在中转上传把对象推上桶之前先拒掉注定超配额的请求，
 * 省掉一次无谓的 64MB PUT。它本身不具并发正确性，真正的登记必须走 `registerAttachmentWithinQuota`。
 */
export async function assertUserStorageQuota(userId: string, incomingBytes: number): Promise<void> {
    const [row] = await db
        .select({ used: sql<string>`coalesce(sum(${attachments.size}), 0)::text` })
        .from(attachments)
        .where(eq(attachments.userId, userId));
    checkUserStorageQuota(incomingBytes, row?.used);
}

/**
 * 为一次预签名直传登记台账：在用户级 advisory lock 内校验「已登记容量 + 未完成预留」并写入 pending 行。
 *
 * 预签名地址一旦签发，客户端就能直接往桶里写数据。不预留的话，反复签发而不登记（complete）
 * 就能绕过 2GB 配额把桶写满，而且这些对象没有任何元数据记录，永远无人回收。
 */
export async function reserveUploadLedger(row: typeof attachmentUploads.$inferInsert & { id: string; declaredSize: number }): Promise<void> {
    const userId = row.userId!;
    await db.transaction(async (tx) => {
        // 与附件登记同一把用户级锁：预留与登记看到的是同一个容量快照
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'attachments:' + userId}, 0))`);
        const [usage] = await tx
            .select({
                used: sql<string>`coalesce(sum(${attachments.size}), 0)::text`,
            })
            .from(attachments)
            .where(eq(attachments.userId, userId));
        const [reserved] = await tx
            .select({ bytes: sql<string>`coalesce(sum(${attachmentUploads.declaredSize}), 0)::text` })
            .from(attachmentUploads)
            .where(and(eq(attachmentUploads.userId, userId), eq(attachmentUploads.status, 'pending'), gt(attachmentUploads.expiresAt, new Date())));
        checkUserStorageQuota(row.declaredSize, usage?.used, reserved?.bytes);
        await tx.insert(attachmentUploads).values(row);
    });
}

/**
 * 清理过期的预签名台账，返回回收的记录数。
 *
 * 两段式：先在短事务里用 FOR UPDATE SKIP LOCKED 把过期行原子地认领为 abandoned（多实例不会重复处理同一行），
 * 再在事务外删除对象；删除失败的行改回 pending，下一轮继续重试，不会留下无人认领的孤儿对象。
 */
export async function purgeExpiredUploadLedger(): Promise<number> {
    const now = new Date();
    const claimed = await db.transaction(async (tx) => {
        const stale = await tx
            .select({ id: attachmentUploads.id })
            .from(attachmentUploads)
            .where(and(eq(attachmentUploads.status, 'pending'), lte(attachmentUploads.expiresAt, now)))
            .limit(100)
            .for('update', { skipLocked: true });
        if (!stale.length) return [];
        return tx
            .update(attachmentUploads)
            .set({ status: 'abandoned', updatedAt: now })
            .where(
                inArray(
                    attachmentUploads.id,
                    stale.map((row) => row.id),
                ),
            )
            .returning({
                id: attachmentUploads.id,
                objectKey: attachmentUploads.objectKey,
                storageConfigId: attachmentUploads.storageConfigId,
            });
    });
    if (!claimed.length) return 0;

    const failedIds: string[] = [];
    const configs = new Map<string, StorageConfig | null>();
    for (const row of claimed) {
        if (!configs.has(row.storageConfigId ?? '')) {
            configs.set(row.storageConfigId ?? '', await resolveStoredStorageConfig(row.storageConfigId).catch(() => null));
        }
        const config = configs.get(row.storageConfigId ?? '')!;
        if (!config) continue; // 配置已被删除：对象本身已无法访问，直接放弃台账记录
        try {
            await deleteObject(config, row.objectKey);
        } catch (error) {
            failedIds.push(row.id);
            logger.warn('storage.expired_upload_cleanup_failed', { objectKey: row.objectKey, ...errorLogFields(error) });
        }
    }
    if (failedIds.length) {
        await db.update(attachmentUploads).set({ status: 'pending', updatedAt: new Date() }).where(inArray(attachmentUploads.id, failedIds));
    }
    // 已放弃的记录保留 7 天便于排查，之后删除
    await db
        .delete(attachmentUploads)
        .where(and(eq(attachmentUploads.status, 'abandoned'), lt(attachmentUploads.updatedAt, new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000))));
    return claimed.length - failedIds.length;
}

/**
 * 删除用户前的对象清理：级联删除只会带走附件元数据，对象会留在桶里成为永远无法访问的孤儿。
 * 按各自的存储配置批量删除；某个配置已不存在时跳过（对象本就不可达），不阻塞用户删除。
 */
export async function deleteUserStorageObjects(userId: string): Promise<{ deletedCount: number }> {
    const [registered, pending] = await Promise.all([
        db.select({ objectKey: attachments.objectKey, storageConfigId: attachments.storageConfigId }).from(attachments).where(eq(attachments.userId, userId)),
        db
            .select({ objectKey: attachmentUploads.objectKey, storageConfigId: attachmentUploads.storageConfigId })
            .from(attachmentUploads)
            .where(and(eq(attachmentUploads.userId, userId), eq(attachmentUploads.status, 'pending'))),
    ]);
    const byConfig = new Map<string, string[]>();
    for (const row of [...registered, ...pending]) {
        const key = row.storageConfigId ?? '';
        if (!key) continue; // 历史数据没有配置归属，无法确定对象在哪个桶
        const list = byConfig.get(key) ?? [];
        list.push(row.objectKey);
        byConfig.set(key, list);
    }
    let deletedCount = 0;
    for (const [configId, keys] of byConfig) {
        try {
            const config = await resolveStoredStorageConfig(configId);
            deletedCount += (await deleteStorageObjectsByKeys(config, keys)).deletedCount;
        } catch (error) {
            // 删除用户不应因为对象存储暂时不可用而失败；残留对象记日志，由运维按 key 清理
            logger.error('storage.delete_user_objects_failed', { userId, storageConfigId: configId, count: keys.length, ...errorLogFields(error) });
        }
    }
    return { deletedCount };
}

/**
 * 附件登记：把「同一对象去重」「累计用量校验」「插入行」放进同一个事务，并在事务里持有用户级 advisory lock。
 *
 * 此前两条上传通道都是先 `assertUserStorageQuota()` 求和、再各自独立 `insert`：同一用户并发
 * 发 N 个请求时，每个请求读到的都是改动前的总量，于是全部通过闸门并全部落库，配额被永久超出
 * （没有任何回收路径会把它压回去）。`billing.ts` 开通会员用的是同一套「锁 + 事务内重读」，
 * 这里对齐同一个写法。
 *
 * 去重也必须在锁内做：直传重试（响应丢失后再发一次 complete）在锁外查「这条 objectKey 登记过没有」
 * 时，两个并发请求会同时查到「没有」，各自插一行、两行共用同一个对象——删掉任一行都会连带删对象，
 * 另一行就成了永久死链。同时配合 (user_id, object_key) 唯一索引兜底。
 *
 * 返回值里的 `duplicateOf` 表示本次没有新插入行，而是命中了同一用户下已登记的同 key 记录。
 * 调用方若在把对象推上桶之后才登记，捕获到 413 时必须自己删掉那个对象（直传通道就是这么做的）。
 */
export async function registerAttachmentWithinQuota(
    row: typeof attachments.$inferInsert & { id: string },
): Promise<{ id: string; duplicateOf: typeof attachments.$inferSelect | null }> {
    const userId = row.userId;
    const incomingBytes = row.size ?? 0;
    return db.transaction(async (tx) => {
        // 锁键与会员开通的锁分开：那把锁按 userId 原样哈希，两把锁同名会互相排队
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'attachments:' + userId}, 0))`);
        if (row.objectKey) {
            const [existing] = await tx
                .select()
                .from(attachments)
                .where(and(eq(attachments.userId, userId), eq(attachments.objectKey, row.objectKey)))
                .limit(1);
            // 命中即幂等返回：既不重复插行，也不重复占用配额
            if (existing) return { id: existing.id, duplicateOf: existing };
        }
        const [used] = await tx
            .select({ used: sql<string>`coalesce(sum(${attachments.size}), 0)::text` })
            .from(attachments)
            .where(eq(attachments.userId, userId));
        // 同步计入其他未完成且未过期的预签名台账预留容量（排除当前正在 complete 的自身 objectKey），
        // 防止「预签名占位 + 中转并发上传」在清理窗口内叠破 2GB 配额上限。
        const pendingConditions = [eq(attachmentUploads.userId, userId), eq(attachmentUploads.status, 'pending'), gt(attachmentUploads.expiresAt, new Date())];
        if (row.objectKey) pendingConditions.push(ne(attachmentUploads.objectKey, row.objectKey));
        const [reserved] = await tx
            .select({ bytes: sql<string>`coalesce(sum(${attachmentUploads.declaredSize}), 0)::text` })
            .from(attachmentUploads)
            .where(and(...pendingConditions));
        checkUserStorageQuota(incomingBytes, used?.used, reserved?.bytes);
        const [inserted] = await tx
            .insert(attachments)
            .values(row)
            .onConflictDoNothing({ target: [attachments.userId, attachments.objectKey] })
            .returning({ id: attachments.id });
        if (!inserted) {
            // 唯一索引兜底：并发的同 objectKey 请求已有一方落库，命中即幂等返回
            const [existingAfter] = await tx
                .select()
                .from(attachments)
                .where(and(eq(attachments.userId, userId), eq(attachments.objectKey, row.objectKey)))
                .limit(1);
            if (existingAfter) return { id: existingAfter.id, duplicateOf: existingAfter };
            throw createError({ statusCode: 409, statusMessage: '附件登记冲突，请稍后重试' });
        }
        return { id: row.id, duplicateOf: null };
    });
}
