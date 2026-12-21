import { count, desc, eq } from 'drizzle-orm';
import { agents, conversations, messages, user } from '../../db/schema';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { intParam } from '../../utils/query';

const CONVERSATIONS_LIST_LIMIT = 200;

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
