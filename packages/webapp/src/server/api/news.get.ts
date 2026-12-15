import type { NewsListResponse, NewsSummary } from '@commons/contract';
import { and, asc, desc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { defineEventHandler, getQuery } from 'h3';
import { news } from '../db/schema';
import { db } from '../utils/db';
import { requireUser } from '../utils/guard';
import { intParam, likePattern } from '../utils/query';

/**
 * 用户端资讯列表：只返回已发布内容。
 * `pinned` 优先排序；返回值 satisfies 共享契约 NewsListResponse（import type 编译期擦除，
 * 不触碰 server 运行时边界），Date 字段显式转 ISO——线上形状本就是 JSON 序列化结果。
 * 列表不返回正文，避免首屏传输大量 Markdown。
 */
const toSummary = (row: {
    id: string;
    title: string;
    summary: string | null;
    coverImage: string | null;
    category: string;
    tags: string[] | null;
    pinned: boolean;
    viewCount: number;
    publishedAt: Date | null;
    createdAt: Date;
}): NewsSummary => ({
    id: row.id,
    title: row.title,
    summary: row.summary ?? '',
    coverImage: row.coverImage ?? '',
    category: row.category,
    tags: row.tags ?? [],
    pinned: row.pinned,
    viewCount: row.viewCount,
    publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
});

export default defineEventHandler(async (event): Promise<NewsListResponse> => {
    await requireUser(event);
    const query = getQuery(event);
    const page = intParam(query.page, 1, 1, 1e6);
    const pageSize = intParam(query.pageSize, 10, 1, 50);
    const category = typeof query.category === 'string' && query.category !== 'all' ? query.category : '';
    const keyword = typeof query.keyword === 'string' ? query.keyword.trim() : '';

    const published = and(eq(news.status, 'published'), or(isNull(news.publishedAt), lte(news.publishedAt, new Date())));
    const filters = [published];
    if (category) filters.push(eq(news.category, category));
    if (keyword) filters.push(sql`(${news.title} ilike ${likePattern(keyword)} or ${news.summary} ilike ${likePattern(keyword)})`);
    const where = and(...filters);

    // 列表、总数、分类聚合三条查询互不依赖，并发发出。
    const [items, [totalRow], categories] = await Promise.all([
        db
            .select({
                id: news.id,
                title: news.title,
                summary: news.summary,
                coverImage: news.coverImage,
                category: news.category,
                tags: news.tags,
                pinned: news.pinned,
                viewCount: news.viewCount,
                publishedAt: news.publishedAt,
                createdAt: news.createdAt,
            })
            .from(news)
            .where(where)
            .orderBy(desc(news.pinned), desc(news.publishedAt), desc(news.createdAt))
            .limit(pageSize)
            .offset((page - 1) * pageSize),
        db
            .select({ count: sql<number>`count(*)::int` })
            .from(news)
            .where(where),
        db
            .select({ category: news.category, count: sql<number>`count(*)::int` })
            .from(news)
            .where(published)
            .groupBy(news.category)
            .orderBy(asc(news.category)),
    ]);

    return {
        items: items.map(toSummary),
        total: totalRow?.count ?? 0,
        page,
        pageSize,
        categories: categories.map((row) => ({ value: row.category, count: row.count })),
    };
});
