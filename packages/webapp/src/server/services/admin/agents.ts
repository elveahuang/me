import { generateText } from 'ai';
import { count, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
    agentKnowledgeBases,
    agentMcpServers,
    agentSkills,
    agentTools,
    agents,
    conversations,
    knowledgeBases,
    mcpServers,
    providers,
    skills,
    tools,
} from '../../db/schema';
import {
    normalizeAgentIdList,
    normalizeAgentMaxSteps,
    normalizeAgentMaxTokens,
    normalizeAgentModel,
    normalizeAgentName,
    normalizeAgentTemperature,
    normalizeAgentText,
} from '../../utils/admin-agent-input';
import { normalizeAdminBoolean } from '../../utils/admin-boolean';
import { replaceAgentKnowledgeBases, replaceAgentMcpServers, replaceAgentSkills, replaceAgentTools } from '../../utils/agent-skills';
import type { ApiContext } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { assertProviderExists, resolveModel } from '../../utils/providers';
import { readOptionalJsonBody } from '../../utils/request-body';

const AutoConfigSchema = z.object({
    description: z.string().min(5).max(2000),
});

const AUTO_CONFIG_TIMEOUT_MS = 120_000;

async function loadAutoConfigOptions() {
    const [providerRows, skillRows, toolRows, mcpRows, kbRows] = await Promise.all([
        db.select().from(providers).where(eq(providers.enabled, true)),
        db.select({ id: skills.id, name: skills.name, description: skills.description }).from(skills).where(eq(skills.enabled, true)),
        db.select({ id: tools.id, name: tools.name, type: tools.type, description: tools.description }).from(tools).where(eq(tools.enabled, true)),
        db.select({ id: mcpServers.id, name: mcpServers.name }).from(mcpServers).where(eq(mcpServers.enabled, true)),
        db.select({ id: knowledgeBases.id, name: knowledgeBases.name, description: knowledgeBases.description }).from(knowledgeBases),
    ]);

    return {
        providers: providerRows.map((p) => ({ id: p.id, name: p.name, models: p.models })),
        skills: skillRows,
        tools: toolRows,
        mcpServers: mcpRows,
        knowledgeBases: kbRows,
    };
}

export async function handleGetAdminAgents(c: ApiContext) {
    await requireAdmin(c);
    const [rows, allSkills, allTools, bindings, toolBindings, kbBindings, allKbs, mcpBindings, allMcp, providerRows] = await Promise.all([
        db.select().from(agents).orderBy(desc(agents.createdAt)),
        db.select().from(skills),
        db.select().from(tools),
        db.select().from(agentSkills),
        db.select().from(agentTools),
        db.select().from(agentKnowledgeBases),
        db.select({ id: knowledgeBases.id, name: knowledgeBases.name }).from(knowledgeBases),
        db.select().from(agentMcpServers),
        db.select({ id: mcpServers.id, name: mcpServers.name }).from(mcpServers),
        db.select({ id: providers.id, name: providers.name, models: providers.models }).from(providers),
    ]);

    const skillsById = new Map(allSkills.map((s) => [s.id, s]));
    const toolsById = new Map(allTools.map((t) => [t.id, t]));
    const providerById = new Map(providerRows.map((p) => [p.id, p]));
    const groupAgentIds = <T extends { agentId: string }>(list: T[], key: (row: T) => string) => {
        const map = new Map<string, string[]>();
        for (const row of list) {
            const value = key(row);
            const bucket = map.get(row.agentId);
            if (bucket) bucket.push(value);
            else map.set(row.agentId, [value]);
        }
        return map;
    };
    const skillIdsByAgent = groupAgentIds(bindings, (b) => b.skillId);
    const toolIdsByAgent = groupAgentIds(toolBindings, (b) => b.toolId);
    const kbIdsByAgent = groupAgentIds(kbBindings, (b) => b.kbId);
    const mcpIdsByAgent = groupAgentIds(mcpBindings, (b) => b.mcpServerId);
    const kbById = new Map(allKbs.map((k) => [k.id, k]));
    const mcpById = new Map(allMcp.map((m) => [m.id, m]));
    const pick = <T>(ids: string[] | undefined, byId: Map<string, T>) => (ids ?? []).map((id) => byId.get(id)).filter((v): v is T => Boolean(v));

    return c.json(
        rows.map((agent) => {
            const skillIds = skillIdsByAgent.get(agent.id) ?? [];
            const toolIds = toolIdsByAgent.get(agent.id) ?? [];
            const kbIds = kbIdsByAgent.get(agent.id) ?? [];
            const mcpIds = mcpIdsByAgent.get(agent.id) ?? [];
            return {
                ...agent,
                skillIds,
                skills: pick(skillIds, skillsById),
                toolIds,
                tools: pick(toolIds, toolsById),
                kbIds,
                knowledgeBases: pick(kbIds, kbById),
                mcpIds,
                mcpServers: pick(mcpIds, mcpById),
                provider: agent.providerId ? (providerById.get(agent.providerId) ?? null) : null,
            };
        }),
    );
}

export async function handlePostAdminAgentsAutoConfig(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const parsed = AutoConfigSchema.safeParse(body);
    if (!parsed.success) {
        throw createApiError({ statusCode: 400, statusMessage: '请描述这个智能体的用途（至少 5 个字）' });
    }

    const options = await loadAutoConfigOptions();
    const { model } = await resolveModel();

    const system = [
        '你是智能体平台的配置助手。根据用户描述，为平台生成一个智能体配置草案。',
        '必须只输出一个合法的 JSON 对象，不要输出任何额外的问候、解释或代码块标记，字段如下：',
        '{"name": string, "avatar": string(单个emoji), "description": string, "systemPrompt": string, "providerId": string|null, "model": string, "skillIds": string[], "toolIds": string[], "mcpIds": string[], "kbIds": string[], "temperature": number, "maxTokens": number|null, "maxSteps": number}',
        '- providerId 为对应供应商的 id，model 为该供应商支持的模型 id',
        '- skillIds / toolIds / mcpIds / kbIds 只能从候选列表中挑选匹配的 id，无关留空数组',
        '- Skill 是提示词指令块，Tool 是可执行能力；按用途分别挑选',
        '- systemPrompt 要具体、专业、有针对性，以中文书写',
        '- temperature 适合该角色的温度（0.1~1.0），maxSteps 默认为 6',
    ].join('\n');

    const promptUser = [
        `## 智能体用途描述\n${parsed.data.description}`,
        '',
        '## 可选供应商与模型',
        options.providers.map((p) => `- 供应商 id: "${p.id}", 名称: "${p.name}", 支持模型: ${p.models.join(', ')}`).join('\n') || '（无供应商）',
        '',
        '## 可选 Skills',
        options.skills.map((s) => `- id: "${s.id}", 名称: "${s.name}", 描述: "${s.description}"`).join('\n') || '（暂无）',
        '',
        '## 可选 Tools',
        options.tools.map((t) => `- id: "${t.id}", 名称: "${t.name}", 类型: "${t.type}", 描述: "${t.description}"`).join('\n') || '（暂无）',
        '',
        '## 可选 MCP 服务器',
        options.mcpServers.map((m) => `- id: "${m.id}", 名称: "${m.name}"`).join('\n') || '（暂无）',
        '',
        '## 可选知识库',
        options.knowledgeBases.map((k) => `- id: "${k.id}", 名称: "${k.name}", 描述: "${k.description}"`).join('\n') || '（暂无）',
    ].join('\n');

    let modelText: string;
    const abortController = new AbortController();
    const timeoutTimer = setTimeout(() => abortController.abort(Object.assign(new Error('AI 生成配置超时'), { name: 'TimeoutError' })), AUTO_CONFIG_TIMEOUT_MS);
    try {
        const result = await generateText({
            model,
            instructions: system,
            prompt: promptUser,
            abortSignal: abortController.signal,
            maxRetries: 0,
        });
        modelText = result.text;
    } catch (error) {
        if (abortController.signal.aborted || (error as { name?: string })?.name === 'TimeoutError' || (error as { name?: string })?.name === 'AbortError') {
            throw createApiError({ statusCode: 504, statusMessage: 'AI 生成配置超时，请稍后重试或简化描述' });
        }
        throw error;
    } finally {
        clearTimeout(timeoutTimer);
    }

    const raw = modelText
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/```\s*$/, '');

    let draft: unknown;
    try {
        draft = JSON.parse(raw);
    } catch {
        throw createApiError({ statusCode: 502, statusMessage: 'AI 返回的配置不是合法 JSON，请重试' });
    }

    const checked = z
        .object({
            name: z.string().min(1).max(50),
            avatar: z.string().min(1).max(8).default('🤖'),
            description: z.string().max(500).default(''),
            systemPrompt: z.string().max(8000).default(''),
            providerId: z.string().nullable().default(null),
            model: z.string().min(1).max(100).default('deepseek-chat'),
            skillIds: z.array(z.string()).default([]),
            toolIds: z.array(z.string()).default([]),
            mcpIds: z.array(z.string()).default([]),
            kbIds: z.array(z.string()).default([]),
            temperature: z.number().min(0).max(2).default(0.7),
            maxTokens: z.number().int().positive().nullable().default(null),
            maxSteps: z.number().int().min(1).max(30).default(6),
        })
        .safeParse(draft);

    if (!checked.success) {
        throw createApiError({ statusCode: 502, statusMessage: 'AI 返回的配置字段不完整，请重试' });
    }

    return c.json({
        ...checked.data,
        providerId: checked.data.providerId && options.providers.some((p) => p.id === checked.data.providerId) ? checked.data.providerId : null,
        skillIds: checked.data.skillIds.filter((id) => options.skills.some((s) => s.id === id)),
        toolIds: checked.data.toolIds.filter((id) => options.tools.some((t) => t.id === id)),
        mcpIds: checked.data.mcpIds.filter((id) => options.mcpServers.some((m) => m.id === id)),
        kbIds: checked.data.kbIds.filter((id) => options.knowledgeBases.some((k) => k.id === id)),
    });
}

export async function handlePostAdminAgents(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const name = normalizeAgentName(body.name);
    const providerId = await assertProviderExists(body.providerId);

    const id = crypto.randomUUID();
    const row = await db.transaction(async (tx) => {
        const [inserted] = await tx
            .insert(agents)
            .values({
                id,
                name,
                emoji: normalizeAgentText(body.emoji, 'emoji', 32) ?? '🤖',
                avatar: normalizeAgentText(body.avatar, 'avatar', 500),
                description: normalizeAgentText(body.description, 'description', 500) ?? '',
                systemPrompt: normalizeAgentText(body.systemPrompt, 'systemPrompt', 20000) ?? '',
                model: normalizeAgentModel(body.model),
                providerId,
                selfConfig: normalizeAdminBoolean(body.selfConfig, 'selfConfig', false),
                enabled: normalizeAdminBoolean(body.enabled, 'enabled', true),
                temperature: normalizeAgentTemperature(body.temperature, 0.7),
                maxTokens: normalizeAgentMaxTokens(body.maxTokens),
                maxSteps: normalizeAgentMaxSteps(body.maxSteps, 6),
            })
            .returning();
        await replaceAgentSkills(id, normalizeAgentIdList(body.skillIds, 'skillIds'), tx);
        await replaceAgentTools(id, normalizeAgentIdList(body.toolIds, 'toolIds'), tx);
        await replaceAgentKnowledgeBases(id, normalizeAgentIdList(body.kbIds, 'kbIds'), tx);
        await replaceAgentMcpServers(id, normalizeAgentIdList(body.mcpIds, 'mcpIds'), tx);
        return inserted;
    });

    return c.json(row);
}

export async function handlePatchAdminAgentsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const body = await readOptionalJsonBody(c);

    const patch: Partial<typeof agents.$inferInsert> = { updatedAt: new Date() };
    if (body.name !== undefined) patch.name = normalizeAgentName(body.name);
    if (body.emoji !== undefined) patch.emoji = normalizeAgentText(body.emoji, 'emoji', 32) ?? '🤖';
    if (body.avatar !== undefined) patch.avatar = normalizeAgentText(body.avatar, 'avatar', 500);
    if (body.description !== undefined) patch.description = normalizeAgentText(body.description, 'description', 500) ?? '';
    if (body.systemPrompt !== undefined) patch.systemPrompt = normalizeAgentText(body.systemPrompt, 'systemPrompt', 20000) ?? '';
    if (body.model !== undefined) patch.model = normalizeAgentModel(body.model);
    if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
    if (body.temperature !== undefined) patch.temperature = normalizeAgentTemperature(body.temperature, 0.7);
    if (body.maxTokens !== undefined) patch.maxTokens = normalizeAgentMaxTokens(body.maxTokens);
    if (body.maxSteps !== undefined) patch.maxSteps = normalizeAgentMaxSteps(body.maxSteps, 6);
    if (body.selfConfig !== undefined) patch.selfConfig = normalizeAdminBoolean(body.selfConfig, 'selfConfig', false);
    if (body.providerId !== undefined) patch.providerId = await assertProviderExists(body.providerId);

    const row = await db.transaction(async (tx) => {
        const [updated] = await tx.update(agents).set(patch).where(eq(agents.id, id)).returning();
        if (!updated) throw createApiError({ statusCode: 404, statusMessage: '智能体不存在' });

        if (body.skillIds) await replaceAgentSkills(id, normalizeAgentIdList(body.skillIds, 'skillIds'), tx);
        if (body.toolIds) await replaceAgentTools(id, normalizeAgentIdList(body.toolIds, 'toolIds'), tx);
        if (body.kbIds) await replaceAgentKnowledgeBases(id, normalizeAgentIdList(body.kbIds, 'kbIds'), tx);
        if (body.mcpIds) await replaceAgentMcpServers(id, normalizeAgentIdList(body.mcpIds, 'mcpIds'), tx);
        return updated;
    });

    return c.json(row);
}

export async function handleDeleteAdminAgentsId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('id');
    const rawForce = c.req.query('force');
    const force = rawForce === '1' || rawForce === 'true';

    // conversations.agent_id 是 ON DELETE CASCADE：删智能体会连带删掉所有用户与它的聊天记录且不可恢复。
    // 默认拦截，只有管理员显式带 force=1 才执行级联删除。
    const [convCount] = await db.select({ n: count() }).from(conversations).where(eq(conversations.agentId, id));
    const conversationCount = Number(convCount?.n ?? 0);
    if (conversationCount > 0 && !force) {
        throw createApiError({
            statusCode: 409,
            statusMessage: `该智能体有 ${conversationCount} 个用户会话，删除会连带清除全部聊天记录；确认删除请带 force=1，或改为停用`,
        });
    }

    const deleted = await db.delete(agents).where(eq(agents.id, id)).returning({ id: agents.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '智能体不存在' });
    return c.json({ ok: true });
}
