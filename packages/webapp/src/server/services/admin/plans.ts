import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { membershipPlans, orders, userMemberships } from '../../db/schema';
import { planMonthlyPriceCentsField, planQuotaPerDayField, planSortOrderField, planYearlyPriceCentsField } from '../../utils/admin-plan-input';
import type { ApiContext } from '../../utils/api-context';
import { invalidatePlansCache, listPlans } from '../../utils/billing';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { readOptionalJsonBody } from '../../utils/request-body';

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

export async function handleGetAdminPlans(c: ApiContext) {
    await requireAdmin(c);
    return c.json(await listPlans(true));
}

export async function handlePostAdminPlans(c: ApiContext) {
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
}

export async function handlePatchAdminPlansId(c: ApiContext) {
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
}

export async function handleDeleteAdminPlansId(c: ApiContext) {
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
}
