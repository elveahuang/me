import { desc, eq } from 'drizzle-orm';
import { skills } from '../../db/schema';
import { normalizeAdminBoolean } from '../../utils/admin-boolean';
import { SKILL_DESCRIPTION_MAX, SKILL_INSTRUCTIONS_MAX, normalizeSkillName, normalizeSkillText } from '../../utils/admin-skill-input';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { readOptionalJsonBody } from '../../utils/request-body';

export async function handleGetAdminSkills(c: ApiContext) {
    await requireAdmin(c);
    return c.json(await db.select().from(skills).orderBy(desc(skills.createdAt)));
}

export async function handlePostAdminSkills(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const name = normalizeSkillName(body.name);
    const id = crypto.randomUUID();
    const [row] = await db
        .insert(skills)
        .values({
            id,
            name,
            description: body.description === undefined ? '' : normalizeSkillText(body.description, 'description', SKILL_DESCRIPTION_MAX),
            instructions: body.instructions === undefined ? '' : normalizeSkillText(body.instructions, 'instructions', SKILL_INSTRUCTIONS_MAX),
            enabled: normalizeAdminBoolean(body.enabled, 'enabled', true),
        })
        .returning();
    return c.json(row);
}

export async function handlePatchAdminSkillsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const body = await readOptionalJsonBody(c);

    const patch: Partial<typeof skills.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = normalizeSkillName(body.name);
    if (body.description !== undefined) patch.description = normalizeSkillText(body.description, 'description', SKILL_DESCRIPTION_MAX);
    if (body.instructions !== undefined) patch.instructions = normalizeSkillText(body.instructions, 'instructions', SKILL_INSTRUCTIONS_MAX);
    if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
    const [row] = await db.update(skills).set(patch).where(eq(skills.id, id)).returning();
    if (!row) throw createApiError({ statusCode: 404, statusMessage: '技能不存在' });
    return c.json(row);
}

export async function handleDeleteAdminSkillsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const deleted = await db.delete(skills).where(eq(skills.id, id)).returning({ id: skills.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '技能不存在' });
    return c.json({ ok: true });
}
