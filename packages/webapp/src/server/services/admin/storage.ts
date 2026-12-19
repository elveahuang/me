import { and, count, desc, eq, ilike, ne, or, sql, type SQL } from 'drizzle-orm';
import { agents, attachments, conversations, messages, orders, storageConfigs, user } from '../../db/schema';
import { normalizeAdminBoolean } from '../../utils/admin-boolean';
import { assertUserId, normalizeBanReason, performUserAction, removeAuthUser } from '../../utils/admin-user-action';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { errorLogFields, logger } from '../../utils/logger';
import { intParam, likePattern } from '../../utils/query';
import { readOptionalJsonBody } from '../../utils/request-body';
import {
    buildPublicUrl,
    deleteObject,
    deleteStorageObjectsByKeys,
    deleteUserStorageObjects,
    invalidateStorageConfigCache,
    MAX_FILE_SIZE_MB_LIMIT,
    normalizePublicBaseUrl,
    normalizeStorageEndpoint,
    resolveStorageConfig,
    resolveStoredStorageConfig,
    sanitizeStorageConfig,
    testStorageConnection,
} from '../../utils/storage';

const STORAGE_EDITABLE_FIELDS = ['name', 'provider', 'endpoint', 'region', 'bucket', 'accessKeyId', 'publicBaseUrl', 'prefix'] as const;
const STORAGE_PATCH_STRING_FIELDS = ['name', 'provider', 'region', 'bucket', 'accessKeyId', 'publicBaseUrl', 'prefix'] as const;
const STORAGE_BOOLEAN_FIELDS = ['forcePathStyle', 'enabled', 'isDefault'] as const;
const SECRET_PLACEHOLDER = '********';

const USER_ROLES = new Set(['admin', 'editor', 'user']);
const ROLES = ['admin', 'editor', 'user'];
const ACTIONS = ['set-role', 'ban', 'unban'] as const;
const CONVERSATIONS_LIST_LIMIT = 200;

function buildStorageCreatePatch(body: Record<string, unknown>): Record<string, unknown> {
    const patch: Record<string, unknown> = {};
    for (const key of STORAGE_EDITABLE_FIELDS) {
        if (body[key] === undefined) continue;
        if (key === 'endpoint') {
            patch.endpoint = normalizeStorageEndpoint(body.endpoint);
            continue;
        }
        if (key === 'publicBaseUrl') {
            patch.publicBaseUrl = normalizePublicBaseUrl(body.publicBaseUrl);
            continue;
        }
        if (key === 'prefix') {
            patch.prefix = String(body.prefix ?? '').replace(/^\/+|\/+$/g, '') || 'uploads';
            continue;
        }
        patch[key] = body[key] === null ? '' : String(body[key]);
    }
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
    const patch = buildStorageCreatePatch(body);
    const name = String(patch.name ?? '').trim();
    const bucket = String(patch.bucket ?? '').trim();
    if (!name) throw createApiError({ statusCode: 400, statusMessage: 'name 必填' });
    if (!bucket) throw createApiError({ statusCode: 400, statusMessage: 'bucket 必填' });
    if (!patch.endpoint) throw createApiError({ statusCode: 400, statusMessage: 'endpoint 必填' });

    const id = crypto.randomUUID();
    const isDefault = patch.isDefault === true;
    const values = {
        id,
        name,
        provider: String(patch.provider ?? 's3') || 's3',
        endpoint: String(patch.endpoint),
        region: String(patch.region ?? 'us-east-1') || 'us-east-1',
        bucket,
        accessKeyId: String(patch.accessKeyId ?? ''),
        secretAccessKey: String(patch.secretAccessKey ?? ''),
        forcePathStyle: (patch.forcePathStyle as boolean | undefined) ?? true,
        publicBaseUrl: String(patch.publicBaseUrl ?? ''),
        prefix: String(patch.prefix ?? 'uploads') || 'uploads',
        maxFileSizeMb: Number(patch.maxFileSizeMb ?? 20),
        allowedMimeTypes: (patch.allowedMimeTypes as string[]) ?? [],
        enabled: (patch.enabled as boolean | undefined) ?? true,
        isDefault,
    };

    await db.transaction(async (tx) => {
        if (isDefault) await tx.update(storageConfigs).set({ isDefault: false, updatedAt: new Date() }).where(eq(storageConfigs.isDefault, true));
        await tx.insert(storageConfigs).values(values);
    });
    invalidateStorageConfigCache();
    const [row] = await db.select().from(storageConfigs).where(eq(storageConfigs.id, id));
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

    const patch: Record<string, unknown> = { updatedAt: new Date() };
    for (const key of STORAGE_PATCH_STRING_FIELDS) {
        if (body[key] !== undefined) {
            if (key === 'publicBaseUrl') {
                patch.publicBaseUrl = normalizePublicBaseUrl(body.publicBaseUrl);
                continue;
            }
            const value = body[key] === null ? '' : String(body[key]);
            if (key === 'prefix') patch.prefix = value.replace(/^\/+|\/+$/g, '') || 'uploads';
            else patch[key] = value;
        }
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

    if (patch.name !== undefined && !String(patch.name).trim()) {
        throw createApiError({ statusCode: 400, statusMessage: 'name 不能为空' });
    }
    if (patch.bucket !== undefined && !String(patch.bucket).trim()) {
        throw createApiError({ statusCode: 400, statusMessage: 'bucket 不能为空' });
    }

    // 已有附件的对象落在这个配置当前的 endpoint / bucket / prefix 下：改动任何一项都会让历史附件
    // 全部无法访问（读错桶），删除附件时还会拿新配置去删另一个桶里的同名对象。要迁移就新建配置再切默认存储。
    const relocating = (['endpoint', 'bucket', 'prefix'] as const).filter((key) => patch[key] !== undefined);
    if (relocating.length) {
        const changed = relocating.some((key) => {
            const next = key === 'bucket' || key === 'endpoint' ? String(patch[key]) : String(patch[key]);
            return next !== existing[key];
        });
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

    await db.transaction(async (tx) => {
        if (patch.isDefault === true) {
            await tx.update(storageConfigs).set({ isDefault: false, updatedAt: new Date() }).where(ne(storageConfigs.id, id));
        }
        await tx.update(storageConfigs).set(patch).where(eq(storageConfigs.id, id));
    });
    invalidateStorageConfigCache();

    const [row] = await db.select().from(storageConfigs).where(eq(storageConfigs.id, id));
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
        // 只删除该存储配置下已登记的附件对象，再删除元数据与配置：
        // 避免按 bucket/prefix 清空误删同桶其他配置的对象，也避免留下无法访问的孤儿对象
        try {
            const rows = await db.select({ objectKey: attachments.objectKey }).from(attachments).where(eq(attachments.storageConfigId, id));
            await purgeKeys(rows.map((row) => row.objectKey));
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
        const remaining = await tx
            .select({ id: attachments.id, objectKey: attachments.objectKey })
            .from(attachments)
            .where(eq(attachments.storageConfigId, id));
        if (remaining.length && !force) {
            throw createApiError({ statusCode: 409, statusMessage: '该存储下仍有附件，请先清理附件或使用强制删除' });
        }
        if (remaining.length) {
            try {
                await purgeKeys(remaining.map((row) => row.objectKey));
            } catch (error) {
                logger.error('admin_storage.purge_objects_race_failed', { storageConfigId: id, ...errorLogFields(error) });
                throw createApiError({ statusCode: 502, statusMessage: '清理对象存储数据失败，已中止删除配置' });
            }
            await tx.delete(attachments).where(eq(attachments.storageConfigId, id));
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

export async function handleGetAdminConversations(c: ApiContext) {
    await requireAdmin(c);
    const userId = c.req.query('userId') || undefined;
    const where = userId ? eq(conversations.userId, userId) : undefined;

    const [rows, [totals]] = await Promise.all([
        db
            .select({
                id: conversations.id,
                title: conversations.title,
                userId: conversations.userId,
                userName: user.name,
                userEmail: user.email,
                agentId: conversations.agentId,
                agentName: agents.name,
                createdAt: conversations.createdAt,
                updatedAt: conversations.updatedAt,
            })
            .from(conversations)
            .innerJoin(user, eq(user.id, conversations.userId))
            .innerJoin(agents, eq(agents.id, conversations.agentId))
            .where(where)
            .orderBy(desc(conversations.updatedAt))
            .limit(CONVERSATIONS_LIST_LIMIT),
        db
            .select({ total: count() })
            .from(conversations)
            .innerJoin(user, eq(user.id, conversations.userId))
            .innerJoin(agents, eq(agents.id, conversations.agentId))
            .where(where),
    ]);

    return c.json({ conversations: rows, total: Number(totals?.total ?? 0), limit: CONVERSATIONS_LIST_LIMIT });
}

export async function handleGetAdminConversationsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const [conversation] = await db.select().from(conversations).where(eq(conversations.id, id));
    if (!conversation) throw createApiError({ statusCode: 404, statusMessage: '会话不存在' });

    const limit = intParam(c.req.query('limit'), 500, 1, 1000);
    const recent = await db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(desc(messages.seq)).limit(limit);
    const rows = recent.reverse();
    return c.json({ conversation, messages: rows.map((m) => ({ id: m.id, role: m.role, parts: m.parts })) });
}

export async function handleDeleteAdminConversationsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const deleted = await db.delete(conversations).where(eq(conversations.id, id)).returning({ id: conversations.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '会话不存在' });
    return c.json({ ok: true });
}

export async function handleGetAdminUsers(c: ApiContext) {
    await requireAdmin(c);
    const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);
    const page = intParam(c.req.query('page'), 1, 1, 1e6);
    const offset = (page - 1) * pageSize;

    const keyword = (c.req.query('keyword') ?? '').trim();
    const rawRole = c.req.query('role') ?? '';
    const role = USER_ROLES.has(rawRole) ? rawRole : '';

    const conditions: SQL[] = [];
    if (keyword) {
        const pattern = likePattern(keyword);
        const matched = or(ilike(user.name, pattern), ilike(user.email, pattern));
        if (matched) conditions.push(matched);
    }
    if (role) conditions.push(eq(user.role, role));
    const where = conditions.length ? and(...conditions) : undefined;

    const [list, [filtered], [totals]] = await Promise.all([
        db
            .select({
                id: user.id,
                name: user.name,
                email: user.email,
                role: user.role,
                banned: user.banned,
                createdAt: user.createdAt,
            })
            .from(user)
            .where(where)
            .orderBy(desc(user.createdAt))
            .limit(pageSize)
            .offset(offset),
        db.select({ total: count() }).from(user).where(where),
        db
            .select({
                total: count(),
                adminCount: sql<number>`count(*) filter (where ${user.role} = 'admin')::int`,
                bannedCount: sql<number>`count(*) filter (where ${user.banned} is true)::int`,
            })
            .from(user),
    ]);

    const total = Number(filtered?.total ?? 0);
    return c.json({
        users: list,
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        stats: {
            total: Number(totals?.total ?? 0),
            adminCount: Number(totals?.adminCount ?? 0),
            bannedCount: Number(totals?.bannedCount ?? 0),
        },
    });
}

export async function handlePostAdminUsersAction(c: ApiContext) {
    const session = await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const action = body.action as (typeof ACTIONS)[number];
    if (!body.userId || !ACTIONS.includes(action)) {
        throw createApiError({ statusCode: 400, statusMessage: 'userId 与 action 必填' });
    }
    const userId = assertUserId(body.userId);
    if (userId === session.user.id && action !== 'unban') {
        throw createApiError({ statusCode: 400, statusMessage: '不能对自己执行该操作，请让其他管理员处理' });
    }
    if (action === 'set-role' && (!body.role || !ROLES.includes(String(body.role)))) {
        throw createApiError({ statusCode: 400, statusMessage: 'role 不合法' });
    }

    await performUserAction(c.req.raw.headers, userId, action, {
        role: typeof body.role === 'string' ? body.role : undefined,
        banReason: normalizeBanReason(body.banReason),
    });
    return c.json({ ok: true });
}

export async function handleDeleteAdminUsersId(c: ApiContext) {
    await requireAdmin(c);
    const userId = assertUserId(c.req.param('id'));

    // 任意状态的订单都拦：paid/refunded 是营收与退款凭证，pending/closed 也记录着这位用户用过哪个套餐与价格。
    // 级联删除会把这些连同会员记录一并清掉且不可恢复，需要停用账号请改用封禁。
    const [orderStats] = await db
        .select({
            total: count(),
            paid: sql<number>`count(*) filter (where ${orders.status} = 'paid')::int`,
            refunded: sql<number>`count(*) filter (where ${orders.status} = 'refunded')::int`,
        })
        .from(orders)
        .where(eq(orders.userId, userId));
    const orderCount = Number(orderStats?.total ?? 0);
    if (orderCount > 0) {
        const paidCount = Number(orderStats?.paid ?? 0) + Number(orderStats?.refunded ?? 0);
        throw createApiError({
            statusCode: 409,
            statusMessage: paidCount
                ? `该用户有 ${paidCount} 笔已支付/已退款订单，删除会连带清除营收与会员记录，请改用封禁`
                : `该用户有 ${orderCount} 笔订单记录，删除会连带清除订单与会员记录，请改用封禁`,
        });
    }

    // 级联删除只带走附件元数据；对象要在这里显式清理，否则永远留在桶里且无从访问
    await deleteUserStorageObjects(userId);
    await removeAuthUser(c.req.raw.headers, userId);
    return c.json({ ok: true });
}

export async function handleGetAdminTargetUsers(c: ApiContext) {
    await requireAdmin(c);
    const keyword = (c.req.query('keyword') ?? '').trim();
    const limit = intParam(c.req.query('limit'), 30, 1, 100);
    const where = keyword ? sql`${user.name} ilike ${likePattern(keyword)} or ${user.email} ilike ${likePattern(keyword)}` : undefined;

    const [rows, [totalRow]] = await Promise.all([
        db.select({ id: user.id, name: user.name, email: user.email, role: user.role }).from(user).where(where).orderBy(desc(user.createdAt)).limit(limit),
        db
            .select({ count: sql<number>`count(*)::int` })
            .from(user)
            .where(where),
    ]);
    return c.json({ users: rows, total: totalRow?.count ?? 0 });
}
