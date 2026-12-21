import { count, desc, eq, sql } from 'drizzle-orm';
import { agents, conversations, knowledgeBases, mcpServers, membershipPlans, messages, orders, providers, skills, tools, user } from '../../db/schema';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { requireAdmin } from '../../utils/guard';
import { cacheGetOrSet } from '../../utils/redis';

/** 管理端概览统计缓存（15 秒）：首页同时发起多项聚合查询，多人同时打开会把统计查询全压在库上 */
const ADMIN_STATS_CACHE_KEY = 'cache:admin-stats';
const ADMIN_STATS_CACHE_TTL_SEC = 15;

export async function handleGetAdminStats(c: ApiContext) {
    await requireAdmin(c);
    return c.json(await cacheGetOrSet(ADMIN_STATS_CACHE_KEY, ADMIN_STATS_CACHE_TTL_SEC, queryAdminStats));
}

async function queryAdminStats() {
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
    // 将 12 项标量聚合合并为单条 SQL，避免一次统计同时占满默认连接池（DB_POOL_MAX=10）
    const [countsResult, recentUsers, recentConversations, modelUsage] = await Promise.all([
        db.execute<{
            users: number;
            agents: number;
            conversations: number;
            skills: number;
            tools: number;
            providers: number;
            mcp_servers: number;
            knowledge_bases: number;
            plans: number;
            orders: number;
            messages: number;
            active_conversations_24h: number;
        }>(sql`
            SELECT
                (SELECT count(*)::int FROM ${user}) AS users,
                (SELECT count(*)::int FROM ${agents}) AS agents,
                (SELECT count(*)::int FROM ${conversations}) AS conversations,
                (SELECT count(*)::int FROM ${skills}) AS skills,
                (SELECT count(*)::int FROM ${tools}) AS tools,
                (SELECT count(*)::int FROM ${providers}) AS providers,
                (SELECT count(*)::int FROM ${mcpServers}) AS mcp_servers,
                (SELECT count(*)::int FROM ${knowledgeBases}) AS knowledge_bases,
                (SELECT count(*)::int FROM ${membershipPlans}) AS plans,
                (SELECT count(*)::int FROM ${orders}) AS orders,
                (SELECT count(*)::int FROM ${messages}) AS messages,
                (SELECT count(*)::int FROM ${conversations} WHERE ${conversations.updatedAt} >= ${dayAgo}) AS active_conversations_24h
        `),
        db
            .select({ id: user.id, name: user.name, email: user.email, role: user.role, createdAt: user.createdAt })
            .from(user)
            .orderBy(desc(user.createdAt))
            .limit(5),
        db
            .select({
                id: conversations.id,
                title: conversations.title,
                agentName: agents.name,
                agentEmoji: agents.emoji,
                updatedAt: conversations.updatedAt,
            })
            .from(conversations)
            .innerJoin(agents, eq(conversations.agentId, agents.id))
            .orderBy(desc(conversations.updatedAt))
            .limit(5),
        db
            .select({ model: agents.model, value: count(conversations.id) })
            .from(conversations)
            .innerJoin(agents, eq(conversations.agentId, agents.id))
            .groupBy(agents.model)
            .orderBy(desc(count(conversations.id))),
    ]);

    const totals = countsResult[0];
    return {
        users: Number(totals?.users ?? 0),
        agents: Number(totals?.agents ?? 0),
        conversations: Number(totals?.conversations ?? 0),
        skills: Number(totals?.skills ?? 0),
        tools: Number(totals?.tools ?? 0),
        providers: Number(totals?.providers ?? 0),
        mcpServers: Number(totals?.mcp_servers ?? 0),
        knowledgeBases: Number(totals?.knowledge_bases ?? 0),
        plans: Number(totals?.plans ?? 0),
        orders: Number(totals?.orders ?? 0),
        messages: Number(totals?.messages ?? 0),
        activeConversations24h: Number(totals?.active_conversations_24h ?? 0),
        recentUsers,
        recentConversations,
        modelUsage: modelUsage.map((r) => ({ model: r.model, conversations: Number(r.value) })),
    };
}
