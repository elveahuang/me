import { and, desc, eq, sql } from 'drizzle-orm';
import { news } from '../../db/schema';
import type { ApiContext } from '../../utils/api-context';
import { normalizeNewsBody } from '../../utils/content-ops';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { intParam, likePattern } from '../../utils/query';
import { readOptionalJsonBody } from '../../utils/request-body';

export async function handleGetAdminNews(c: ApiContext) {
    await requireAdmin(c);
    const rawStatus = c.req.query('status');
    const status = rawStatus && rawStatus !== 'all' ? rawStatus : '';
    const rawCategory = c.req.query('category');
    const category = rawCategory && rawCategory !== 'all' ? rawCategory : '';
    const keyword = (c.req.query('keyword') ?? '').trim();
    const page = intParam(c.req.query('page'), 1, 1, 1e6);
    const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);

    const filters = [];
    if (status) filters.push(eq(news.status, status));
    if (category) filters.push(eq(news.category, category));
    if (keyword) filters.push(sql`(${news.title} ilike ${likePattern(keyword)} or ${news.summary} ilike ${likePattern(keyword)})`);
    const where = filters.length ? and(...filters) : undefined;

    const [items, [totalRow]] = await Promise.all([
        db
            .select({
                id: news.id,
                title: news.title,
                summary: news.summary,
                coverImage: news.coverImage,
                category: news.category,
                tags: news.tags,
                status: news.status,
                pinned: news.pinned,
                viewCount: news.viewCount,
                publishedAt: news.publishedAt,
                createdAt: news.createdAt,
                updatedAt: news.updatedAt,
            })
            .from(news)
            .where(where)
            .orderBy(desc(news.pinned), desc(news.createdAt))
            .limit(pageSize)
            .offset((page - 1) * pageSize),
        db
            .select({ count: sql<number>`count(*)::int` })
            .from(news)
            .where(where),
    ]);

    return c.json({ items, total: totalRow?.count ?? 0, page, pageSize });
}

export async function handlePostAdminNews(c: ApiContext) {
    const session = await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const patch = normalizeNewsBody(body);
    const title = String(patch.title ?? '');
    if (!title) throw createApiError({ statusCode: 400, statusMessage: '标题必填' });

    const id = crypto.randomUUID();
    const [row] = await db
        .insert(news)
        .values({
            id,
            title,
            summary: patch.summary ?? '',
            content: patch.content ?? '',
            coverImage: patch.coverImage ?? '',
            category: patch.category || 'general',
            tags: patch.tags ?? [],
            status: patch.status ?? 'draft',
            pinned: patch.pinned === true,
            authorId: session.user.id,
            publishedAt: patch.publishedAt ?? null,
        })
        .returning();
    return c.json(row);
}

export async function handleGetAdminNewsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const [existing] = await db.select().from(news).where(eq(news.id, id));
    if (!existing) throw createApiError({ statusCode: 404, statusMessage: '资讯不存在' });
    return c.json(existing);
}

export async function handlePatchAdminNewsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const [existing] = await db.select().from(news).where(eq(news.id, id));
    if (!existing) throw createApiError({ statusCode: 404, statusMessage: '资讯不存在' });

    const body = await readOptionalJsonBody(c);
    const patch: Partial<typeof news.$inferInsert> = { updatedAt: new Date(), ...normalizeNewsBody(body, { existing }) };
    const [row] = await db.update(news).set(patch).where(eq(news.id, id)).returning();
    return c.json(row);
}

export async function handleDeleteAdminNewsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const deleted = await db.delete(news).where(eq(news.id, id)).returning({ id: news.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '资讯不存在' });
    return c.json({ ok: true });
}
