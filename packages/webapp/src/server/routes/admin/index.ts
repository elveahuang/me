import { and, count, desc, eq, gte, ilike, lte, or, sql, type SQL } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import {
    agents,
    conversations,
    knowledgeBases,
    mcpServers,
    membershipPlans,
    messages,
    orders,
    providers,
    skills,
    tools,
    user,
    userMemberships,
} from '../../db/schema';
import { planMonthlyPriceCentsField, planQuotaPerDayField, planSortOrderField, planYearlyPriceCentsField } from '../../utils/admin-plan-input';
import { closeStalePendingOrders, invalidatePlansCache, listPlans, requestOrderRefund } from '../../utils/billing';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { intParam, likePattern } from '../../utils/query';
import { readOptionalJsonBody } from '../../utils/request-body';
import { readSystemSettings, setCurrentSystemSettings, writeSystemSettings, type SystemSettings } from '../../utils/system-settings';
import { adminAgentsRouter } from './agents';
import { adminContentRouter } from './content';
import { adminKnowledgeBasesRouter } from './knowledge-bases';
import { adminInfraRouter } from './storage';

const LOCALES = ['zh-CN', 'en-US'];
const THEME_MODES = ['light', 'dark', 'system'];
const THEME_BRANDS = ['blue', 'green', 'yellow', 'red'];
const SITE_TITLE_MAX = 60;

const ORDER_STATUSES = new Set(['pending', 'paid', 'closed', 'refunded']);

const PlanSchema = z.object({
    code: z
        .string()
        .regex(/^[a-z0-9_-]+$/i, '编码只能包含字母数字、- 和 _')
        .max(30),
    name: z.string().min(1).max(50),
    description: z.string().max(500).default(''),
    chatQuotaPerDay: planQuotaPerDayField.default(null),
    monthlyPriceCents: planMonthlyPriceCentsField.default(0),
    yearlyPriceCents: planYearlyPriceCentsField.default(null),
    enabled: z.boolean().default(true),
    sortOrder: planSortOrderField.default(0),
});

const PlanPatchSchema = z.object({
    name: z.string().min(1).max(50).optional(),
    description: z.string().max(500).optional(),
    chatQuotaPerDay: planQuotaPerDayField.optional(),
    monthlyPriceCents: planMonthlyPriceCentsField.optional(),
    yearlyPriceCents: planYearlyPriceCentsField.optional(),
    enabled: z.boolean().optional(),
    sortOrder: planSortOrderField.optional(),
});

function buildSettingsPatch(body: Record<string, unknown>): Partial<SystemSettings> {
    const patch: Partial<SystemSettings> = {};
    if (body.siteTitle !== undefined) {
        const title = String(body.siteTitle).trim();
        if (!title) throw createApiError({ statusCode: 400, statusMessage: '系统标题不能为空' });
        if (title.length > SITE_TITLE_MAX) throw createApiError({ statusCode: 400, statusMessage: `系统标题最长 ${SITE_TITLE_MAX} 个字符` });
        patch.siteTitle = title;
    }
    if (body.defaultLocale !== undefined) {
        const locale = String(body.defaultLocale);
        if (!LOCALES.includes(locale)) throw createApiError({ statusCode: 400, statusMessage: '默认语言不受支持' });
        patch.defaultLocale = locale;
    }
    if (body.themeMode !== undefined) {
        const mode = String(body.themeMode);
        if (!THEME_MODES.includes(mode)) throw createApiError({ statusCode: 400, statusMessage: '默认显示模式不受支持' });
        patch.themeMode = mode;
    }
    if (body.themeBrand !== undefined) {
        const brand = String(body.themeBrand);
        if (!THEME_BRANDS.includes(brand)) throw createApiError({ statusCode: 400, statusMessage: '默认品牌色不受支持' });
        patch.themeBrand = brand;
    }
    return patch;
}

function parseDateBoundary(value: string | undefined, isEnd = false): Date | null {
    const raw = value?.trim();
    if (!raw) return null;
    if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
        const dayStart = Date.parse(`${raw}T00:00:00+08:00`);
        if (Number.isNaN(dayStart)) return null;
        return new Date(isEnd ? dayStart + 86_400_000 - 1 : dayStart);
    }
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export const adminRouter = new Hono()
    /** 仪表盘统计 */
    .get('/stats', async (c) => {
        await requireAdmin(c);
        const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const [
            [userCount],
            [agentCount],
            [conversationCount],
            [skillCount],
            [toolCount],
            [providerCount],
            [mcpCount],
            [kbCount],
            [planCount],
            [orderCount],
            [messageCount],
            [activeConversations],
            recentUsers,
            recentConversations,
            modelUsage,
        ] = await Promise.all([
            db.select({ value: count() }).from(user),
            db.select({ value: count() }).from(agents),
            db.select({ value: count() }).from(conversations),
            db.select({ value: count() }).from(skills),
            db.select({ value: count() }).from(tools),
            db.select({ value: count() }).from(providers),
            db.select({ value: count() }).from(mcpServers),
            db.select({ value: count() }).from(knowledgeBases),
            db.select({ value: count() }).from(membershipPlans),
            db.select({ value: count() }).from(orders),
            db.select({ value: count() }).from(messages),
            db.select({ value: count() }).from(conversations).where(gte(conversations.updatedAt, dayAgo)),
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

        return c.json({
            users: Number(userCount?.value ?? 0),
            agents: Number(agentCount?.value ?? 0),
            conversations: Number(conversationCount?.value ?? 0),
            skills: Number(skillCount?.value ?? 0),
            tools: Number(toolCount?.value ?? 0),
            providers: Number(providerCount?.value ?? 0),
            mcpServers: Number(mcpCount?.value ?? 0),
            knowledgeBases: Number(kbCount?.value ?? 0),
            plans: Number(planCount?.value ?? 0),
            orders: Number(orderCount?.value ?? 0),
            messages: Number(messageCount?.value ?? 0),
            activeConversations24h: Number(activeConversations?.value ?? 0),
            recentUsers,
            recentConversations,
            modelUsage: modelUsage.map((r) => ({ model: r.model, conversations: Number(r.value) })),
        });
    })
    /** 系统基础设置 */
    .get('/system-settings', async (c) => {
        await requireAdmin(c);
        return c.json(await readSystemSettings());
    })
    .patch('/system-settings', async (c) => {
        await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const patch = buildSettingsPatch(body);
        const next = await writeSystemSettings(patch);
        setCurrentSystemSettings(next);
        return c.json(next);
    })
    /** 会员套餐管理 */
    .get('/plans', async (c) => {
        await requireAdmin(c);
        return c.json(await listPlans(true));
    })
    .post('/plans', async (c) => {
        await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const parsed = PlanSchema.safeParse(body);
        if (!parsed.success) {
            throw createApiError({ statusCode: 400, statusMessage: `参数错误: ${parsed.error.issues[0]?.message ?? ''}` });
        }

        const [existing] = await db.select().from(membershipPlans).where(eq(membershipPlans.code, parsed.data.code));
        if (existing) throw createApiError({ statusCode: 400, statusMessage: '套餐编码已存在' });

        const [created] = await db
            .insert(membershipPlans)
            .values({
                id: crypto.randomUUID(),
                ...parsed.data,
            })
            .onConflictDoNothing({ target: membershipPlans.code })
            .returning();

        if (!created) throw createApiError({ statusCode: 400, statusMessage: '套餐编码已存在' });

        await invalidatePlansCache();
        return c.json(created, 201);
    })
    .patch('/plans/:id', async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const body = await readOptionalJsonBody(c);
        const parsed = PlanPatchSchema.safeParse(body);
        if (!parsed.success) {
            throw createApiError({ statusCode: 400, statusMessage: `参数错误: ${parsed.error.issues[0]?.message ?? ''}` });
        }

        const [updated] = await db
            .update(membershipPlans)
            .set({ ...parsed.data, updatedAt: new Date() })
            .where(eq(membershipPlans.id, id))
            .returning();
        if (!updated) throw createApiError({ statusCode: 404, statusMessage: '套餐不存在' });

        await invalidatePlansCache();
        return c.json(updated);
    })
    .delete('/plans/:id', async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');

        await db.transaction(async (tx) => {
            const [plan] = await tx.select().from(membershipPlans).where(eq(membershipPlans.id, id)).for('update');
            if (!plan) throw createApiError({ statusCode: 404, statusMessage: '套餐不存在' });
            if (plan.code === 'free') throw createApiError({ statusCode: 400, statusMessage: '免费套餐不可删除（可编辑或下架）' });

            const referencedOrder = await tx.select({ id: orders.id }).from(orders).where(eq(orders.planId, id)).limit(1);
            const referencedMembership = await tx.select({ id: userMemberships.id }).from(userMemberships).where(eq(userMemberships.planId, id)).limit(1);
            if (referencedOrder.length || referencedMembership.length) {
                throw createApiError({ statusCode: 400, statusMessage: '该套餐已有订单或会员记录，请改为下架（enabled=false）' });
            }

            await tx.delete(membershipPlans).where(eq(membershipPlans.id, id));
        });

        await invalidatePlansCache();
        return c.json({ ok: true });
    })
    /** 管理端订单列表 */
    .get('/orders', async (c) => {
        await requireAdmin(c);
        const pageSize = intParam(c.req.query('pageSize'), 20, 1, 100);
        const page = intParam(c.req.query('page'), 1, 1, 1e6);
        const offset = (page - 1) * pageSize;

        const rawStatus = c.req.query('status') ?? '';
        const status = ORDER_STATUSES.has(rawStatus) ? rawStatus : null;
        const keyword = (c.req.query('keyword') ?? '').trim();

        const conditions: SQL[] = [];
        if (status) conditions.push(eq(orders.status, status));
        if (keyword) {
            const pattern = likePattern(keyword);
            const matched = or(ilike(orders.orderNo, pattern), ilike(user.email, pattern), ilike(orders.planCode, pattern));
            if (matched) conditions.push(matched);
        }
        const from = parseDateBoundary(c.req.query('dateFrom'));
        if (from) conditions.push(gte(orders.createdAt, from));
        const to = parseDateBoundary(c.req.query('dateTo'), true);
        if (to) conditions.push(lte(orders.createdAt, to));

        const where = conditions.length ? and(...conditions) : undefined;

        const [list, [totals]] = await Promise.all([
            db
                .select({
                    id: orders.id,
                    orderNo: orders.orderNo,
                    userEmail: user.email,
                    planCode: orders.planCode,
                    period: orders.period,
                    amountCents: orders.amountCents,
                    status: orders.status,
                    provider: orders.provider,
                    providerTradeNo: orders.providerTradeNo,
                    paidAt: orders.paidAt,
                    refundNo: orders.refundNo,
                    refundReason: orders.refundReason,
                    refundedAt: orders.refundedAt,
                    createdAt: orders.createdAt,
                })
                .from(orders)
                .leftJoin(user, eq(orders.userId, user.id))
                .where(where)
                .orderBy(desc(orders.createdAt))
                .limit(pageSize)
                .offset(offset),
            db
                .select({
                    total: count(),
                    paidCount: sql<number>`count(*) filter (where ${orders.status} = 'paid')::int`,
                    pendingCount: sql<number>`count(*) filter (where ${orders.status} = 'pending')::int`,
                    closedCount: sql<number>`count(*) filter (where ${orders.status} = 'closed')::int`,
                    refundedCount: sql<number>`count(*) filter (where ${orders.status} = 'refunded')::int`,
                    paidAmountCents: sql<number>`coalesce(sum(${orders.amountCents}) filter (where ${orders.status} = 'paid'), 0)::bigint`,
                })
                .from(orders)
                .leftJoin(user, eq(orders.userId, user.id))
                .where(where),
        ]);

        const total = Number(totals?.total ?? 0);
        return c.json({
            orders: list,
            page,
            pageSize,
            total,
            totalPages: Math.max(1, Math.ceil(total / pageSize)),
            stats: {
                total,
                paidCount: Number(totals?.paidCount ?? 0),
                pendingCount: Number(totals?.pendingCount ?? 0),
                closedCount: Number(totals?.closedCount ?? 0),
                refundedCount: Number(totals?.refundedCount ?? 0),
                paidAmountCents: Number(totals?.paidAmountCents ?? 0),
            },
        });
    })
    /** 手动清理过期未支付订单 */
    .post('/orders/clean-stale', async (c) => {
        await requireAdmin(c);
        const closedCount = await closeStalePendingOrders();
        return c.json({ ok: true, closedCount });
    })
    /** 管理端订单退款 */
    .post('/orders/:orderNo/refund', async (c) => {
        await requireAdmin(c);
        const orderNo = c.req.param('orderNo');
        const body = await readOptionalJsonBody<{ reason?: unknown }>(c);
        if (body.reason !== undefined && body.reason !== null && typeof body.reason !== 'string') {
            throw createApiError({ statusCode: 400, statusMessage: '退款原因必须为字符串' });
        }
        const reason = typeof body.reason === 'string' ? body.reason.trim() : undefined;
        return c.json(await requestOrderRefund(orderNo, reason));
    })
    .route('/', adminAgentsRouter)
    .route('/knowledge-bases', adminKnowledgeBasesRouter)
    .route('/', adminInfraRouter)
    .route('/', adminContentRouter);
