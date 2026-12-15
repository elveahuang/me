import { and, desc, eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { z } from 'zod';
import { agents, conversations, messages } from '../db/schema';
import { db } from '../utils/db';
import { createApiError } from '../utils/errors';
import { requireUser } from '../utils/guard';
import { intParam } from '../utils/query';
import { readCappedJsonBody } from '../utils/request-body';

const CreateConversationSchema = z.object({
    agentId: z.string().min(1),
    title: z.string().trim().max(100).optional(),
});

const PatchConversationSchema = z.object({
    title: z.string().min(1).max(100),
});

export const conversationsRouter = new Hono()
    /** 当前用户会话列表 */
    .get('/', async (c) => {
        const session = await requireUser(c);
        const agentId = c.req.query('agentId') || undefined;
        const limit = intParam(c.req.query('limit'), 50, 1, 200);
        const offset = intParam(c.req.query('offset'), 0, 0, 1e12);

        const rows = await db
            .select({
                id: conversations.id,
                title: conversations.title,
                agentId: conversations.agentId,
                agentName: agents.name,
                updatedAt: conversations.updatedAt,
            })
            .from(conversations)
            .innerJoin(agents, eq(agents.id, conversations.agentId))
            .where(agentId ? and(eq(conversations.userId, session.user.id), eq(conversations.agentId, agentId)) : eq(conversations.userId, session.user.id))
            .orderBy(desc(conversations.updatedAt))
            .limit(limit)
            .offset(offset);
        return c.json(rows);
    })
    /** 新建空会话 */
    .post('/', async (c) => {
        const session = await requireUser(c);
        const body = (await readCappedJsonBody<Record<string, unknown>>(c)) ?? {};

        const parsed = CreateConversationSchema.safeParse(body);
        if (!parsed.success) {
            throw createApiError({ statusCode: 400, statusMessage: 'agentId 必填，会话标题不能超过 100 字符' });
        }
        const { agentId, title } = parsed.data;

        const [agent] = await db.select().from(agents).where(eq(agents.id, agentId));
        if (!agent || !agent.enabled) {
            throw createApiError({ statusCode: 404, statusMessage: '智能体不存在' });
        }

        const id = crypto.randomUUID();
        await db.insert(conversations).values({
            id,
            userId: session.user.id,
            agentId,
            title: title || '新对话',
        });
        const [row] = await db.select().from(conversations).where(eq(conversations.id, id));
        return c.json(row);
    })
    /** 获取会话详情与近期消息 */
    .get('/:id', async (c) => {
        const session = await requireUser(c);
        const id = c.req.param('id');

        const [conversation] = await db
            .select()
            .from(conversations)
            .where(and(eq(conversations.id, id), eq(conversations.userId, session.user.id)));
        if (!conversation) {
            throw createApiError({ statusCode: 404, statusMessage: '会话不存在' });
        }

        const limit = intParam(c.req.query('limit'), 500, 1, 1000);
        const recent = await db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(desc(messages.seq)).limit(limit);
        const rows = recent.reverse();
        return c.json({ conversation, messages: rows.map((m) => ({ id: m.id, role: m.role, parts: m.parts })) });
    })
    /** 重命名会话 */
    .patch('/:id', async (c) => {
        const session = await requireUser(c);
        const id = c.req.param('id');
        const body = (await readCappedJsonBody<Record<string, unknown>>(c)) ?? {};

        const parsed = PatchConversationSchema.safeParse(body);
        if (!parsed.success) {
            throw createApiError({ statusCode: 400, statusMessage: '会话标题不能为空且不能超过 100 字符' });
        }

        const [existing] = await db
            .select()
            .from(conversations)
            .where(and(eq(conversations.id, id), eq(conversations.userId, session.user.id)));
        if (!existing) {
            throw createApiError({ statusCode: 404, statusMessage: '会话不存在' });
        }

        const [updated] = await db.update(conversations).set({ title: parsed.data.title, updatedAt: new Date() }).where(eq(conversations.id, id)).returning();
        return c.json(updated);
    })
    /** 删除会话 */
    .delete('/:id', async (c) => {
        const session = await requireUser(c);
        const id = c.req.param('id');

        const deleted = await db
            .delete(conversations)
            .where(and(eq(conversations.id, id), eq(conversations.userId, session.user.id)))
            .returning({ id: conversations.id });
        if (!deleted.length) {
            throw createApiError({ statusCode: 404, statusMessage: '会话不存在' });
        }
        return c.json({ ok: true });
    })
    /** 分页拉取会话消息列表 */
    .get('/:id/messages', async (c) => {
        const session = await requireUser(c);
        const id = c.req.param('id');
        const limit = intParam(c.req.query('limit'), 200, 1, 500);

        const [conversation] = await db.select().from(conversations).where(eq(conversations.id, id));
        if (!conversation || conversation.userId !== session.user.id) {
            throw createApiError({ statusCode: 404, statusMessage: '会话不存在' });
        }

        const recent = await db.select().from(messages).where(eq(messages.conversationId, id)).orderBy(desc(messages.seq)).limit(limit);
        const rows = recent.reverse();
        return c.json(rows.map((m) => ({ id: m.id, role: m.role, parts: m.parts })));
    });
