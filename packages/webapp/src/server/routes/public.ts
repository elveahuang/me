import type { MeResponse, NewsListResponse, NewsSummary, NotificationsResponse } from '@commons/contract';
import { and, asc, desc, eq, gte, inArray, isNull, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import {
    agentKnowledgeBases,
    agentMcpServers,
    agentSkills,
    agentTools,
    agents,
    bulletins,
    conversations,
    knowledgeBases,
    mcpServers,
    news,
    skills,
    tools,
} from '../db/schema';
import { getMembershipStatus, listPlans } from '../utils/billing';
import { db } from '../utils/db';
import { createApiError } from '../utils/errors';
import { requireUser } from '../utils/guard';
import { countUnreadNotifications, listUserNotifications, markNotificationsRead } from '../utils/notify';
import { listPaymentProviders } from '../utils/payments';
import { WechatPayProvider } from '../utils/payments/wechat';
import { peekModelAvailability } from '../utils/providers';
import { intParam, likePattern } from '../utils/query';
import { cacheGet, cacheSet, getRedisClient } from '../utils/redis';
import { readCappedJsonBody } from '../utils/request-body';
import { getCurrentSystemSettings } from '../utils/system-settings';
import { isWechatOAuthConfigured } from '../utils/wechat';

const VIEW_DEDUP_WINDOW_SECONDS = 1800;
const VIEW_DEDUP_WINDOW_MS = VIEW_DEDUP_WINDOW_SECONDS * 1000;
const memoryViews = new Map<string, number>();

function pruneMemoryViews(now: number) {
    if (memoryViews.size < 5000) return;
    for (const [key, expiresAt] of memoryViews) {
        if (expiresAt <= now) memoryViews.delete(key);
    }
}

async function shouldCountView(newsId: string, userId: string): Promise<boolean> {
    const key = `news:view:${newsId}:${userId}`;
    const now = Date.now();

    const cached = await cacheGet<number>(key);
    if (cached !== null && cached !== undefined && now - Number(cached) < VIEW_DEDUP_WINDOW_MS) {
        return false;
    }

    pruneMemoryViews(now);
    const memoryExpiry = memoryViews.get(key);
    if (memoryExpiry && memoryExpiry > now) return false;
    memoryViews.set(key, now + VIEW_DEDUP_WINDOW_MS);

    await cacheSet(key, now, VIEW_DEDUP_WINDOW_SECONDS);
    return true;
}

const toNewsSummary = (row: {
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

export const publicRouter = new Hono()
    /** 健康探针：无鉴权、无副作用 */
    .get('/health', async (c) => {
        const start = Date.now();
        const checks: Record<string, { status: 'up' | 'down' | 'degraded' | 'not_configured' }> = {};

        try {
            await db.execute(sql`SELECT 1`);
            checks.database = { status: 'up' };
        } catch {
            checks.database = { status: 'down' };
        }

        try {
            const client = await getRedisClient();
            if (client) {
                await client.ping();
                checks.redis = { status: 'up' };
            } else {
                checks.redis = { status: 'degraded' };
            }
        } catch {
            checks.redis = { status: 'degraded' };
        }

        try {
            const payConfigured = WechatPayProvider.shared().isConfigured();
            const oauthConfigured = isWechatOAuthConfigured();
            checks.wechat = { status: payConfigured && oauthConfigured ? 'up' : payConfigured || oauthConfigured ? 'degraded' : 'not_configured' };
        } catch {
            checks.wechat = { status: 'degraded' };
        }

        try {
            const availability = await peekModelAvailability();
            checks.modelProvider = { status: availability.available ? 'up' : 'not_configured' };
        } catch {
            checks.modelProvider = { status: 'degraded' };
        }

        const isHealthy = checks.database?.status === 'up';
        const isReady = isHealthy && checks.modelProvider?.status === 'up';
        c.header('Cache-Control', 'no-store');

        return c.json({
            status: !isHealthy ? 'unhealthy' : isReady ? 'healthy' : 'degraded',
            ready: isReady,
            timestamp: new Date().toISOString(),
            totalLatencyMs: Date.now() - start,
            checks,
        });
    })
    /** 公开系统设置探针 */
    .get('/system-settings', (c) => {
        return c.json(getCurrentSystemSettings());
    })
    /** 会员套餐列表（用户侧） */
    .get('/plans', async (c) => {
        await requireUser(c);
        const plans = await listPlans(false);
        return c.json({ plans, providers: listPaymentProviders() });
    })
    /** 当前登录用户画像、统计指标与会员权益状态 */
    .get('/me', async (c) => {
        const session = await requireUser(c);
        const [[convStat], membership] = await Promise.all([
            db
                .select({ count: sql<number>`count(*)::int` })
                .from(conversations)
                .where(eq(conversations.userId, session.user.id)),
            getMembershipStatus(session.user.id),
        ]);

        const body: MeResponse = {
            user: {
                id: session.user.id,
                name: session.user.name,
                email: session.user.email,
                emailVerified: session.user.emailVerified,
                image: session.user.image,
                role: session.user.role ?? 'user',
                banned: session.user.banned,
            },
            stats: {
                totalConversations: convStat?.count ?? 0,
            },
            membership,
        };
        return c.json(body);
    })
    /** 智能体广场列表 */
    .get('/agents', async (c) => {
        await requireUser(c);

        const rows = await db
            .select({
                id: agents.id,
                name: agents.name,
                emoji: agents.emoji,
                avatar: agents.avatar,
                description: agents.description,
            })
            .from(agents)
            .where(eq(agents.enabled, true))
            .orderBy(asc(agents.createdAt));

        if (!rows.length) return c.json([]);

        const bound = await db
            .select({ agentId: agentSkills.agentId, id: skills.id, name: skills.name })
            .from(agentSkills)
            .innerJoin(skills, eq(skills.id, agentSkills.skillId))
            .where(
                and(
                    inArray(
                        agentSkills.agentId,
                        rows.map((row) => row.id),
                    ),
                    eq(skills.enabled, true),
                ),
            );

        const byAgent = new Map<string, { id: string; name: string }[]>();
        for (const item of bound) {
            const list = byAgent.get(item.agentId) ?? [];
            list.push({ id: item.id, name: item.name });
            byAgent.set(item.agentId, list);
        }

        return c.json(rows.map((agent) => ({ ...agent, skills: byAgent.get(agent.id) ?? [] })));
    })
    /** 智能体公开详情 */
    .get('/agents/:id', async (c) => {
        await requireUser(c);
        const id = c.req.param('id');

        const [agent] = await db
            .select({
                id: agents.id,
                name: agents.name,
                emoji: agents.emoji,
                avatar: agents.avatar,
                description: agents.description,
                model: agents.model,
                providerId: agents.providerId,
                temperature: agents.temperature,
                maxTokens: agents.maxTokens,
                maxSteps: agents.maxSteps,
                selfConfig: agents.selfConfig,
            })
            .from(agents)
            .where(and(eq(agents.id, id), eq(agents.enabled, true)));
        if (!agent) {
            throw createApiError({ statusCode: 404, statusMessage: '智能体不存在' });
        }

        const [boundSkills, boundTools, boundKnowledgeBases, boundMcpServers] = await Promise.all([
            db
                .select({ id: skills.id, name: skills.name, description: skills.description })
                .from(agentSkills)
                .innerJoin(skills, eq(skills.id, agentSkills.skillId))
                .where(and(eq(agentSkills.agentId, id), eq(skills.enabled, true))),
            db
                .select({ id: tools.id, name: tools.name, type: tools.type, description: tools.description })
                .from(agentTools)
                .innerJoin(tools, eq(tools.id, agentTools.toolId))
                .where(and(eq(agentTools.agentId, id), eq(tools.enabled, true))),
            db
                .select({ id: knowledgeBases.id, name: knowledgeBases.name })
                .from(agentKnowledgeBases)
                .innerJoin(knowledgeBases, eq(knowledgeBases.id, agentKnowledgeBases.kbId))
                .where(eq(agentKnowledgeBases.agentId, id)),
            db
                .select({ id: mcpServers.id, name: mcpServers.name })
                .from(agentMcpServers)
                .innerJoin(mcpServers, eq(mcpServers.id, agentMcpServers.mcpServerId))
                .where(and(eq(agentMcpServers.agentId, id), eq(mcpServers.enabled, true))),
        ]);

        return c.json({
            ...agent,
            skills: boundSkills,
            tools: boundTools,
            knowledgeBases: boundKnowledgeBases,
            mcpServers: boundMcpServers,
        });
    })
    /** 用户端宣传栏 */
    .get('/bulletins', async (c) => {
        await requireUser(c);
        const position = c.req.query('position') ?? '';

        const now = new Date();
        const filters = [
            eq(bulletins.enabled, true),
            or(isNull(bulletins.startsAt), lte(bulletins.startsAt, now)),
            or(isNull(bulletins.endsAt), gte(bulletins.endsAt, now)),
        ];
        if (position) filters.push(eq(bulletins.position, position));

        const rows = await db
            .select()
            .from(bulletins)
            .where(and(...filters))
            .orderBy(asc(bulletins.sortOrder), desc(bulletins.createdAt));

        return c.json({ bulletins: rows });
    })
    /** 用户端资讯列表 */
    .get('/news', async (c) => {
        await requireUser(c);
        const page = intParam(c.req.query('page'), 1, 1, 1e6);
        const pageSize = intParam(c.req.query('pageSize'), 10, 1, 50);
        const rawCat = c.req.query('category');
        const category = rawCat && rawCat !== 'all' ? rawCat : '';
        const keyword = (c.req.query('keyword') ?? '').trim();

        const published = and(eq(news.status, 'published'), or(isNull(news.publishedAt), lte(news.publishedAt, new Date())));
        const filters = [published];
        if (category) filters.push(eq(news.category, category));
        if (keyword) filters.push(sql`(${news.title} ilike ${likePattern(keyword)} or ${news.summary} ilike ${likePattern(keyword)})`);
        const where = and(...filters);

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

        const body: NewsListResponse = {
            items: items.map(toNewsSummary),
            total: totalRow?.count ?? 0,
            page,
            pageSize,
            categories: categories.map((row) => ({ value: row.category, count: row.count })),
        };
        return c.json(body);
    })
    /** 资讯详情 */
    .get('/news/:id', async (c) => {
        const session = await requireUser(c);
        const id = c.req.param('id');

        const published = and(eq(news.status, 'published'), or(isNull(news.publishedAt), lte(news.publishedAt, new Date())));
        const [row] = await db
            .select()
            .from(news)
            .where(and(published, eq(news.id, id)));
        if (!row) {
            throw createApiError({ statusCode: 404, statusMessage: '资讯不存在或已下线' });
        }

        const counted = await shouldCountView(id, session.user.id);
        let viewCount = row.viewCount;
        if (counted) {
            await db
                .update(news)
                .set({ viewCount: sql`${news.viewCount} + 1` })
                .where(eq(news.id, id));
            viewCount += 1;
        }

        const sameCategory = row.category
            ? await db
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
                  .where(and(published, ne(news.id, id), eq(news.category, row.category)))
                  .orderBy(desc(news.publishedAt))
                  .limit(4)
            : [];

        let related = sameCategory;
        if (related.length < 4) {
            const excludeIds = [id, ...related.map((item) => item.id)];
            const fill = await db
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
                .where(and(published, notInArray(news.id, excludeIds)))
                .orderBy(desc(news.pinned), desc(news.publishedAt))
                .limit(4 - related.length);
            related = [...related, ...fill];
        }

        return c.json({ ...row, viewCount, related, viewCounted: counted });
    })
    /** 用户端通知列表 */
    .get('/notifications', async (c) => {
        const session = await requireUser(c);
        const page = intParam(c.req.query('page'), 1, 1, 1e6);
        const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);
        const rawUnread = c.req.query('unread');
        const onlyUnread = rawUnread === '1' || rawUnread === 'true';
        const rawType = c.req.query('type');
        const type = rawType && rawType !== 'all' ? rawType : undefined;

        const [result, unread] = await Promise.all([
            listUserNotifications(session.user.id, { page, pageSize, onlyUnread, type }),
            countUnreadNotifications(session.user.id),
        ]);

        const body: NotificationsResponse = {
            items: result.items.map((row) => ({
                ...row,
                createdAt: row.createdAt.toISOString(),
                readAt: row.readAt ? row.readAt.toISOString() : null,
            })),
            total: result.total,
            unread,
            page: result.page,
            pageSize: result.pageSize,
        };
        return c.json(body);
    })
    /** 未读角标计数 */
    .get('/notifications/unread', async (c) => {
        const session = await requireUser(c);
        const unread = await countUnreadNotifications(session.user.id);
        return c.json({ unread });
    })
    /** 标记通知已读 */
    .post('/notifications/read', async (c) => {
        const session = await requireUser(c);
        const body = await readCappedJsonBody<{ ids?: unknown }>(c);
        const ids = Array.isArray(body?.ids) ? body.ids.map((v) => String(v)).filter(Boolean) : undefined;

        const updated = await markNotificationsRead(session.user.id, ids);
        const unread = await countUnreadNotifications(session.user.id);
        return c.json({ ok: true, updated, unread });
    });
