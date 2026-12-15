import { generateText } from 'ai';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { agentKnowledgeBases, agentMcpServers, agentSkills, agentTools, agents, knowledgeBases, mcpServers, providers, skills, tools } from '../../db/schema';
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
import { normalizeProviderModels } from '../../utils/admin-provider-input';
import { SKILL_DESCRIPTION_MAX, SKILL_INSTRUCTIONS_MAX, normalizeSkillName, normalizeSkillText } from '../../utils/admin-skill-input';
import { normalizeToolConfig, normalizeToolDescription, normalizeToolName, normalizeToolType } from '../../utils/admin-tool-input';
import { replaceAgentKnowledgeBases, replaceAgentMcpServers, replaceAgentSkills, replaceAgentTools } from '../../utils/agent-skills';
import type { ApiRouteMap } from '../../utils/api-context';
import { db } from '../../utils/db';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import {
    MCP_TOOL_LIST_BUDGET_MS,
    closeMcpConnections,
    connectMcpServer,
    maskHeaders,
    mergeHeaders,
    normalizeMcpHeaders,
    normalizeMcpName,
    normalizeMcpTransport,
} from '../../utils/mcp';
import { assertAbsoluteHttpUrl, readCappedResponseText } from '../../utils/outbound';
import { assertProviderExists, ensureDefaultProvider, resolveModel } from '../../utils/providers';
import { readOptionalJsonBody } from '../../utils/request-body';

const AutoConfigSchema = z.object({
    description: z.string().min(5).max(2000),
});

const AUTO_CONFIG_TIMEOUT_MS = 120_000;
const ERROR_BODY_MAX_BYTES = 2_000;
const MODELS_BODY_MAX_BYTES = 2_000_000;

function maskKey(key: string) {
    if (!key) return '';
    return key.length <= 8 ? '****' : `${key.slice(0, 4)}****${key.slice(-4)}`;
}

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

export const adminAgentRoutes: ApiRouteMap = {
    'GET /api/admin/agents': async (c) => {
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
    },
    'POST /api/admin/agents/auto-config': async (c) => {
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
        try {
            const result = await generateText({
                model,
                system,
                prompt: promptUser,
                timeout: AUTO_CONFIG_TIMEOUT_MS,
            });
            modelText = result.text;
        } catch (error) {
            if ((error as { name?: string })?.name === 'TimeoutError' || (error as { name?: string })?.name === 'AbortError') {
                throw createApiError({ statusCode: 504, statusMessage: 'AI 生成配置超时，请稍后重试或简化描述' });
            }
            throw error;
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
    },
    'POST /api/admin/agents': async (c) => {
        await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const name = normalizeAgentName(body.name);
        const providerId = await assertProviderExists(body.providerId);

        const id = crypto.randomUUID();
        await db.transaction(async (tx) => {
            await tx.insert(agents).values({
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
            });
            await replaceAgentSkills(id, normalizeAgentIdList(body.skillIds, 'skillIds'), tx);
            await replaceAgentTools(id, normalizeAgentIdList(body.toolIds, 'toolIds'), tx);
            await replaceAgentKnowledgeBases(id, normalizeAgentIdList(body.kbIds, 'kbIds'), tx);
            await replaceAgentMcpServers(id, normalizeAgentIdList(body.mcpIds, 'mcpIds'), tx);
        });

        const [row] = await db.select().from(agents).where(eq(agents.id, id));
        return c.json(row);
    },
    'PATCH /api/admin/agents/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const body = await readOptionalJsonBody(c);

        const patch: Record<string, unknown> = { updatedAt: new Date() };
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

        await db.transaction(async (tx) => {
            const [updated] = await tx.update(agents).set(patch).where(eq(agents.id, id)).returning({ id: agents.id });
            if (!updated) throw createApiError({ statusCode: 404, statusMessage: '智能体不存在' });

            if (body.skillIds) await replaceAgentSkills(id, normalizeAgentIdList(body.skillIds, 'skillIds'), tx);
            if (body.toolIds) await replaceAgentTools(id, normalizeAgentIdList(body.toolIds, 'toolIds'), tx);
            if (body.kbIds) await replaceAgentKnowledgeBases(id, normalizeAgentIdList(body.kbIds, 'kbIds'), tx);
            if (body.mcpIds) await replaceAgentMcpServers(id, normalizeAgentIdList(body.mcpIds, 'mcpIds'), tx);
        });

        const [row] = await db.select().from(agents).where(eq(agents.id, id));
        if (!row) throw createApiError({ statusCode: 404, statusMessage: '智能体不存在' });
        return c.json(row);
    },
    'DELETE /api/admin/agents/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const deleted = await db.delete(agents).where(eq(agents.id, id)).returning({ id: agents.id });
        if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '智能体不存在' });
        return c.json({ ok: true });
    },
    'GET /api/admin/skills': async (c) => {
        await requireAdmin(c);
        return c.json(await db.select().from(skills).orderBy(desc(skills.createdAt)));
    },
    'POST /api/admin/skills': async (c) => {
        await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const name = normalizeSkillName(body.name);
        const id = crypto.randomUUID();
        await db.insert(skills).values({
            id,
            name,
            description: body.description === undefined ? '' : normalizeSkillText(body.description, 'description', SKILL_DESCRIPTION_MAX),
            instructions: body.instructions === undefined ? '' : normalizeSkillText(body.instructions, 'instructions', SKILL_INSTRUCTIONS_MAX),
            enabled: normalizeAdminBoolean(body.enabled, 'enabled', true),
        });
        const [row] = await db.select().from(skills).where(eq(skills.id, id));
        return c.json(row);
    },
    'PATCH /api/admin/skills/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const body = await readOptionalJsonBody(c);

        const patch: Record<string, unknown> = { updatedAt: new Date() };
        if (body.name !== undefined) patch.name = normalizeSkillName(body.name);
        if (body.description !== undefined) patch.description = normalizeSkillText(body.description, 'description', SKILL_DESCRIPTION_MAX);
        if (body.instructions !== undefined) patch.instructions = normalizeSkillText(body.instructions, 'instructions', SKILL_INSTRUCTIONS_MAX);
        if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
        await db.update(skills).set(patch).where(eq(skills.id, id));
        const [row] = await db.select().from(skills).where(eq(skills.id, id));
        if (!row) throw createApiError({ statusCode: 404, statusMessage: '技能不存在' });
        return c.json(row);
    },
    'DELETE /api/admin/skills/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const deleted = await db.delete(skills).where(eq(skills.id, id)).returning({ id: skills.id });
        if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '技能不存在' });
        return c.json({ ok: true });
    },
    'GET /api/admin/tools': async (c) => {
        await requireAdmin(c);
        return c.json(await db.select().from(tools).orderBy(desc(tools.createdAt)));
    },
    'POST /api/admin/tools': async (c) => {
        await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const name = normalizeToolName(body.name);
        const config = normalizeToolConfig(body.config);
        const type = body.type === undefined ? 'builtin_time' : normalizeToolType(body.type);
        if (type === 'http' && !config.url) {
            throw createApiError({ statusCode: 400, statusMessage: 'HTTP 工具必须配置 config.url' });
        }
        const id = crypto.randomUUID();
        await db.insert(tools).values({
            id,
            name,
            description: normalizeToolDescription(body.description),
            type,
            config,
            enabled: normalizeAdminBoolean(body.enabled, 'enabled', true),
        });
        const [row] = await db.select().from(tools).where(eq(tools.id, id));
        return c.json(row);
    },
    'PATCH /api/admin/tools/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const body = await readOptionalJsonBody(c);

        const patch: Record<string, unknown> = { updatedAt: new Date() };
        if (body.name !== undefined) patch.name = normalizeToolName(body.name);
        if (body.description !== undefined) patch.description = normalizeToolDescription(body.description);
        if (body.type !== undefined) patch.type = normalizeToolType(body.type);
        if (body.config !== undefined) patch.config = normalizeToolConfig(body.config);
        if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
        await db.update(tools).set(patch).where(eq(tools.id, id));
        const [row] = await db.select().from(tools).where(eq(tools.id, id));
        if (!row) throw createApiError({ statusCode: 404, statusMessage: '工具不存在' });
        return c.json(row);
    },
    'DELETE /api/admin/tools/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const deleted = await db.delete(tools).where(eq(tools.id, id)).returning({ id: tools.id });
        if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '工具不存在' });
        return c.json({ ok: true });
    },
    'GET /api/admin/providers': async (c) => {
        await requireAdmin(c);
        await ensureDefaultProvider();
        const rows = await db.select().from(providers).orderBy(asc(providers.createdAt));
        return c.json(rows.map((p) => ({ ...p, apiKey: maskKey(p.apiKey) })));
    },
    'POST /api/admin/providers': async (c) => {
        await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name) throw createApiError({ statusCode: 400, statusMessage: 'name 必填' });
        if (name.length > 100) throw createApiError({ statusCode: 400, statusMessage: 'name 过长（最多 100 字符）' });
        if (!body.baseUrl) throw createApiError({ statusCode: 400, statusMessage: 'name 和 baseUrl 必填' });

        const isDefault = normalizeAdminBoolean(body.isDefault, 'isDefault', false);
        const enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
        const models = body.models === undefined ? [] : normalizeProviderModels(body.models, 'reject');
        if (body.apiKey !== undefined && typeof body.apiKey !== 'string') {
            throw createApiError({ statusCode: 400, statusMessage: 'apiKey 必须为字符串' });
        }
        const baseUrl = assertAbsoluteHttpUrl('baseUrl', body.baseUrl);
        const id = crypto.randomUUID();

        await db.transaction(async (tx) => {
            if (isDefault) {
                await tx.update(providers).set({ isDefault: false, updatedAt: new Date() }).where(eq(providers.isDefault, true));
            }
            await tx.insert(providers).values({
                id,
                name,
                baseUrl,
                apiKey: typeof body.apiKey === 'string' ? body.apiKey : '',
                models,
                enabled,
                isDefault,
            });
        });
        const [row] = await db.select().from(providers).where(eq(providers.id, id));
        return c.json({ ...row!, apiKey: maskKey(row!.apiKey) });
    },
    'PATCH /api/admin/providers/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const body = await readOptionalJsonBody(c);

        const patch: Record<string, unknown> = { updatedAt: new Date() };
        if (body.name !== undefined) {
            const name = typeof body.name === 'string' ? body.name.trim() : '';
            if (!name) throw createApiError({ statusCode: 400, statusMessage: 'name 必填' });
            if (name.length > 100) throw createApiError({ statusCode: 400, statusMessage: 'name 过长（最多 100 字符）' });
            patch.name = name;
        }
        if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
        if (body.isDefault !== undefined) patch.isDefault = normalizeAdminBoolean(body.isDefault, 'isDefault', false);
        if (body.baseUrl !== undefined) patch.baseUrl = assertAbsoluteHttpUrl('baseUrl', body.baseUrl);
        if (body.models !== undefined) patch.models = normalizeProviderModels(body.models, 'reject');
        if (typeof body.apiKey === 'string' && body.apiKey && !body.apiKey.includes('****')) {
            patch.apiKey = body.apiKey;
        }

        const becomesDefault = patch.isDefault === true;
        await db.transaction(async (tx) => {
            if (becomesDefault) {
                await tx
                    .update(providers)
                    .set({ isDefault: false, updatedAt: new Date() })
                    .where(and(eq(providers.isDefault, true), ne(providers.id, id)));
            }
            const updated = await tx.update(providers).set(patch).where(eq(providers.id, id)).returning({ id: providers.id });
            if (!updated.length) throw createApiError({ statusCode: 404, statusMessage: '供应商不存在' });
        });

        const [row] = await db.select().from(providers).where(eq(providers.id, id));
        if (!row) throw createApiError({ statusCode: 404, statusMessage: '供应商不存在' });
        return c.json({ ...row, apiKey: maskKey(row.apiKey) });
    },
    'DELETE /api/admin/providers/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const deleted = await db.delete(providers).where(eq(providers.id, id)).returning({ id: providers.id });
        if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '供应商不存在' });
        return c.json({ ok: true });
    },
    'POST /api/admin/providers/:id/test': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const [provider] = await db.select().from(providers).where(eq(providers.id, id));
        if (!provider) throw createApiError({ statusCode: 404, statusMessage: '供应商不存在' });

        const baseUrl = provider.baseUrl.replace(/\/+$/, '');
        let res: Response;
        try {
            res = await fetch(`${baseUrl}/models`, {
                headers: provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {},
                signal: AbortSignal.timeout(15000),
            });
        } catch (error) {
            return c.json({ ok: false, message: `连接失败：${error instanceof Error ? error.message : String(error)}` });
        }

        if (!res.ok) {
            const { text } = await readCappedResponseText(res, ERROR_BODY_MAX_BYTES).catch(() => ({ text: '' }));
            return c.json({ ok: false, message: `HTTP ${res.status}：${text.slice(0, 300)}` });
        }

        let modelIds: string[] = [];
        try {
            const { text, truncated } = await readCappedResponseText(res, MODELS_BODY_MAX_BYTES);
            if (truncated) throw new Error('models list truncated');
            const json = JSON.parse(text) as { data?: unknown };
            if (!Array.isArray(json.data)) throw new Error('unexpected /models shape');
            modelIds = normalizeProviderModels(
                json.data.map((m) => (m && typeof m === 'object' ? (m as { id?: unknown }).id : m)),
                'skip',
            ).sort();
        } catch {
            return c.json({ ok: true, message: '连接成功，但 /models 响应无法解析出模型列表', models: provider.models });
        }

        if (modelIds.length) {
            await db.update(providers).set({ models: modelIds, updatedAt: new Date() }).where(eq(providers.id, id));
        }
        return c.json({ ok: true, message: `连接成功，发现 ${modelIds.length} 个模型`, models: modelIds });
    },
    'GET /api/admin/mcp-servers': async (c) => {
        await requireAdmin(c);
        const rows = await db.select().from(mcpServers).orderBy(asc(mcpServers.createdAt));
        return c.json(rows.map((row) => ({ ...row, headers: maskHeaders(row.headers) })));
    },
    'POST /api/admin/mcp-servers': async (c) => {
        await requireAdmin(c);
        const body = await readOptionalJsonBody(c);
        const name = normalizeMcpName(body.name);
        const url = assertAbsoluteHttpUrl('url', body.url);
        const headers = normalizeMcpHeaders(body.headers);
        const enabled = normalizeAdminBoolean(body.enabled, 'enabled', true);
        const id = crypto.randomUUID();

        await db.transaction(async (tx) => {
            await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${name})::bigint)`);
            const existing = await tx.select({ id: mcpServers.id }).from(mcpServers).where(eq(mcpServers.name, name));
            if (existing.length) {
                throw createApiError({ statusCode: 409, statusMessage: `同名 MCP Server「${name}」已存在` });
            }
            await tx.insert(mcpServers).values({
                id,
                name,
                url,
                transport: normalizeMcpTransport(body.transport),
                headers,
                enabled,
            });
        });
        const [row] = await db.select().from(mcpServers).where(eq(mcpServers.id, id));
        return c.json(row ? { ...row, headers: maskHeaders(row.headers) } : row);
    },
    'PATCH /api/admin/mcp-servers/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const body = await readOptionalJsonBody(c);

        const [existing] = await db.select().from(mcpServers).where(eq(mcpServers.id, id));
        if (!existing) throw createApiError({ statusCode: 404, statusMessage: 'MCP Server 不存在' });

        const patch: Record<string, unknown> = { updatedAt: new Date() };
        const renamed = body.name !== undefined;
        const newName = renamed ? normalizeMcpName(body.name) : '';
        if (renamed) patch.name = newName;
        if (body.transport !== undefined) patch.transport = normalizeMcpTransport(body.transport);
        if (body.enabled !== undefined) patch.enabled = normalizeAdminBoolean(body.enabled, 'enabled', existing.enabled);
        if (body.url !== undefined) patch.url = assertAbsoluteHttpUrl('url', body.url);
        if (body.headers !== undefined) patch.headers = mergeHeaders(existing.headers, normalizeMcpHeaders(body.headers));

        if (renamed) {
            await db.transaction(async (tx) => {
                await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${newName})::bigint)`);
                const conflict = await tx
                    .select({ id: mcpServers.id })
                    .from(mcpServers)
                    .where(and(eq(mcpServers.name, newName), ne(mcpServers.id, id)));
                if (conflict.length) {
                    throw createApiError({ statusCode: 409, statusMessage: `同名 MCP Server「${newName}」已存在` });
                }
                await tx.update(mcpServers).set(patch).where(eq(mcpServers.id, id));
            });
        } else {
            await db.update(mcpServers).set(patch).where(eq(mcpServers.id, id));
        }

        const [row] = await db.select().from(mcpServers).where(eq(mcpServers.id, id));
        return c.json(row ? { ...row, headers: maskHeaders(row.headers) } : row);
    },
    'DELETE /api/admin/mcp-servers/:id': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const deleted = await db.delete(mcpServers).where(eq(mcpServers.id, id)).returning({ id: mcpServers.id });
        if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: 'MCP Server 不存在' });
        return c.json({ ok: true });
    },
    'GET /api/admin/mcp-servers/:id/tools': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('id');
        const [server] = await db.select().from(mcpServers).where(eq(mcpServers.id, id));
        if (!server) throw createApiError({ statusCode: 404, statusMessage: 'MCP Server 不存在' });

        let connection;
        try {
            connection = await connectMcpServer(server);
        } catch (error) {
            return c.json({ ok: false, message: `连接失败：${error instanceof Error ? error.message : String(error)}`, tools: [] });
        }

        try {
            let listed: Awaited<ReturnType<typeof connection.client.listTools>>;
            try {
                listed = await connection.client.listTools({ options: { timeout: MCP_TOOL_LIST_BUDGET_MS } });
            } catch (error) {
                return c.json({
                    ok: false,
                    message: `拉取工具列表失败：${error instanceof Error ? error.message : String(error)}`,
                    tools: [],
                });
            }
            return c.json({
                ok: true,
                serverInfo: connection.client.serverInfo,
                tools: (listed.tools ?? []).map((t: { name: string; description?: string; inputSchema?: unknown }) => ({
                    name: `mcp_${server.name.replace(/[^\w]/g, '_')}_${t.name}`,
                    originalName: t.name,
                    description: t.description ?? '',
                    inputSchema: t.inputSchema ?? null,
                })),
            });
        } finally {
            await closeMcpConnections([connection]);
        }
    },
};
