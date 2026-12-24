<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { adminQueries } from '~/lib/admin-queries';
import type { AdminAgentItem as AgentItem, AdminKbItem, AdminMcpItem, AdminProviderItem, AdminSkillItem, AdminToolItem } from '~/types/admin';
const { confirmDialog } = useConfirm();

const { t } = useI18n();
const queryClient = useQueryClient();

type SkillItem = Pick<AdminSkillItem, 'id' | 'name'>;
type KbItem = Pick<AdminKbItem, 'id' | 'name'>;
type ProviderItem = Pick<AdminProviderItem, 'id' | 'name' | 'models' | 'enabled'>;

const agentsQuery = useQuery(adminQueries.agentsList());
const skillsQuery = useQuery(adminQueries.skillsList());
const toolsQuery = useQuery(adminQueries.toolsList());
const kbsQuery = useQuery(adminQueries.knowledgeBasesList());
const mcpQuery = useQuery(adminQueries.mcpList());
const providersQuery = useQuery(adminQueries.providersList());

const agents = computed<AgentItem[]>(() => (agentsQuery.isError.value ? [] : (agentsQuery.data.value ?? [])));
const loading = computed(() => agentsQuery.isPending.value && !agentsQuery.data.value);
const skillList = computed<SkillItem[]>(() => skillsQuery.data.value ?? []);
const toolList = computed<Pick<AdminToolItem, 'id' | 'name' | 'type'>[]>(() => (toolsQuery.data.value ?? []).filter((tool) => tool.enabled));
const kbList = computed<KbItem[]>(() => kbsQuery.data.value ?? []);
const mcpList = computed<Pick<AdminMcpItem, 'id' | 'name'>[]>(() =>
    (mcpQuery.data.value ?? []).filter((s) => s.enabled).map((s) => ({ id: s.id, name: s.name })),
);
const providerList = computed<ProviderItem[]>(() => (providersQuery.data.value ?? []).filter((p) => p.enabled));
const editing = ref<Partial<AgentItem> | null>(null);
const formError = ref('');
const listError = ref('');
const saving = ref(false);

watch(
    () =>
        agentsQuery.error.value ??
        skillsQuery.error.value ??
        toolsQuery.error.value ??
        kbsQuery.error.value ??
        mcpQuery.error.value ??
        providersQuery.error.value,
    (err) => {
        if (err) listError.value = extractApiError(err, t('common.loadFailed'));
    },
    { immediate: true },
);

async function invalidateAgents() {
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.agents.all });
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.stats() });
    await queryClient.invalidateQueries({ queryKey: queryKeys.agents.all });
}

function reload() {
    void Promise.all([agentsQuery.refetch(), skillsQuery.refetch(), toolsQuery.refetch(), kbsQuery.refetch(), mcpQuery.refetch(), providersQuery.refetch()]);
}

const autoConfigModalOpen = ref(false);
const autoConfigPrompt = ref('');
const autoConfigLoading = ref(false);
const autoConfigError = ref('');
/**
 * 「这次生成的结果还归这个表单吗」的令牌。
 *
 * AI 生成配置是一条最长可跑 120 秒的请求，而弹窗头部的 ✕ 不随 loading 禁用，所以期间完全可以
 * 回到列表点某条已有智能体的「编辑」。迟到的响应会把 editing 置成 {} 并整表覆盖 form——
 * 抽屉的 :open 绑的就是 editing !== null，于是它凭空弹回来、里面装的是生成结果而不是用户
 * 正在改的那条；此时点保存走 POST（editing.id 为空），变成「凭空新建一个智能体」且原编辑丢失。
 * 每次改写表单的动作换发新令牌，生成结果落地前比对即可作废。
 */
let formOwner = 0;

const form = reactive({
    name: '',
    emoji: '',
    description: '',
    systemPrompt: '',
    providerId: '',
    model: 'deepseek-chat',
    selfConfig: false,
    enabled: true,
    temperature: 0.7,
    maxTokens: null as number | null,
    maxSteps: 6,
    skillIds: [] as string[],
    toolIds: [] as string[],
    kbIds: [] as string[],
    mcpIds: [] as string[],
});

const selectedProviderModels = computed(() => {
    const p = providerList.value.find((x) => x.id === form.providerId);
    return p?.models?.length ? p.models : ['deepseek-chat', 'deepseek-reasoner'];
});

function openCreate() {
    formOwner++;
    editing.value = {};
    Object.assign(form, {
        name: '',
        emoji: '',
        description: '',
        systemPrompt: '',
        providerId: '',
        model: 'deepseek-chat',
        selfConfig: false,
        enabled: true,
        temperature: 0.7,
        maxTokens: null,
        maxSteps: 6,
        skillIds: [],
        toolIds: [],
        kbIds: [],
        mcpIds: [],
    });
}

function openEdit(agent: AgentItem) {
    formOwner++;
    editing.value = agent;
    Object.assign(form, {
        name: agent.name,
        emoji: agent.emoji ?? agent.avatar ?? '',
        description: agent.description,
        systemPrompt: agent.systemPrompt,
        providerId: agent.providerId ?? '',
        model: agent.model,
        selfConfig: agent.selfConfig,
        enabled: agent.enabled,
        temperature: agent.temperature ?? 0.7,
        maxTokens: agent.maxTokens ?? null,
        maxSteps: agent.maxSteps ?? 6,
        skillIds: [...agent.skillIds],
        toolIds: [...(agent.toolIds ?? [])],
        kbIds: [...agent.kbIds],
        mcpIds: [...(agent.mcpIds ?? [])],
    });
}

async function handleAutoConfig() {
    if (!autoConfigPrompt.value.trim() || autoConfigPrompt.value.trim().length < 5) {
        autoConfigError.value = t('adminForm.agentAutoTooShort');
        return;
    }
    autoConfigLoading.value = true;
    autoConfigError.value = '';
    const owner = ++formOwner;
    try {
        const res = await $fetch<{
            name: string;
            avatar: string;
            description: string;
            systemPrompt: string;
            providerId: string | null;
            model: string;
            skillIds: string[];
            toolIds: string[];
            mcpIds: string[];
            kbIds: string[];
            temperature: number;
            maxTokens: number | null;
            maxSteps: number;
        }>('/api/admin/agents/auto-config', {
            method: 'POST',
            body: { description: autoConfigPrompt.value },
        });

        // 弹窗已被关掉（✕ 不受 loading 约束）或表单已归另一次编辑/新建所有：这一次的结果作废。
        if (!autoConfigModalOpen.value || owner !== formOwner) return;
        editing.value = {};
        Object.assign(form, {
            name: res.name || '',
            emoji: res.avatar || '🤖',
            description: res.description || '',
            systemPrompt: res.systemPrompt || '',
            providerId: res.providerId || '',
            model: res.model || 'deepseek-chat',
            selfConfig: false,
            enabled: true,
            skillIds: res.skillIds || [],
            toolIds: res.toolIds || [],
            kbIds: res.kbIds || [],
            mcpIds: res.mcpIds || [],
            temperature: res.temperature ?? 0.7,
            maxTokens: res.maxTokens ?? null,
            maxSteps: res.maxSteps ?? 6,
        });
        autoConfigModalOpen.value = false;
        autoConfigPrompt.value = '';
    } catch (e) {
        autoConfigError.value = extractApiError(e, t('adminForm.agentAutoFailed'));
    } finally {
        autoConfigLoading.value = false;
    }
}

async function save() {
    if (saving.value) return;
    if (!form.name.trim()) {
        formError.value = t('adminForm.requiredName');
        return;
    }
    formError.value = '';
    saving.value = true;
    try {
        const body = { ...form, providerId: form.providerId || null };
        if (editing.value?.id) {
            await $fetch(`/api/admin/agents/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body });
        } else {
            await $fetch('/api/admin/agents', { method: 'POST', body });
        }
    } catch (e) {
        formError.value = extractApiError(e, t('adminForm.saveFailed'));
        return;
    } finally {
        saving.value = false;
    }
    editing.value = null;
    await invalidateAgents();
    reload();
}

async function remove(id: string) {
    if (!(await confirmDialog(t('adminForm.agentDeleteConfirm')))) return;
    listError.value = '';
    try {
        try {
            await $fetch(`/api/admin/agents/${encodeURIComponent(id)}`, { method: 'DELETE' });
        } catch (e) {
            // 智能体还有用户会话时服务端拒绝级联删除（409），讲清会话数量与风险后再让管理员决定是否强制删除
            if ((e as { statusCode?: number }).statusCode !== 409) throw e;
            if (!(await confirmDialog(extractApiError(e, t('adminForm.deleteFailed')), { confirmLabel: t('adminForm.agentForceDelete') }))) return;
            await $fetch(`/api/admin/agents/${encodeURIComponent(id)}?force=1`, { method: 'DELETE' });
        }
        await invalidateAgents();
        reload();
    } catch (e) {
        listError.value = extractApiError(e, t('adminForm.deleteFailed'));
    }
}
</script>

<template>
    <div>
        <UAlert color="error" variant="soft" v-if="listError" class="mb-4"
            ><template #description
                >{{ listError }} <button type="button" class="ml-2 underline hover:no-underline" @click="reload">{{ t('common.retry') }}</button></template
            ></UAlert
        >
        <div class="mb-0 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('adminForm.agentTitle') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.agentSubtitle') }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <UButton color="neutral" variant="outline" @click="autoConfigModalOpen = true">
                    <span aria-hidden="true">✨</span> {{ t('adminForm.agentAutoTitle') }}
                </UButton>
                <UButton color="primary" variant="solid" @click="openCreate">{{ t('adminForm.agentNew') }}</UButton>
            </div>
        </div>

        <AdminDrawer
            :open="editing !== null"
            :title="editing?.id ? t('common.edit') : t('adminForm.agentNew')"
            width-class="sm:max-w-2xl"
            @close="editing = null"
        >
            <div class="space-y-3">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <UInput size="sm" :aria-label="t('adminForm.namePlaceholder')" v-model="form.name" :placeholder="t('adminForm.namePlaceholder')" />
                    <UInput
                        size="sm"
                        :aria-label="t('adminForm.agentEmojiPlaceholder')"
                        v-model="form.emoji"
                        :placeholder="t('adminForm.agentEmojiPlaceholder')"
                    />
                </div>
                <UInput size="sm" :aria-label="t('adminForm.description')" v-model="form.description" :placeholder="t('adminForm.description')" />
                <UTextarea
                    size="sm"
                    :aria-label="t('adminForm.systemPrompt')"
                    v-model="form.systemPrompt"
                    :placeholder="t('adminForm.systemPrompt')"
                    :rows="3"
                />
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.provider') }}</label>
                        <select
                            :aria-label="t('adminForm.provider')"
                            v-model="form.providerId"
                            class="app-border-line app-bg-surface app-text-strong w-full rounded-md border px-3 py-2 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                        >
                            <option value="">{{ t('adminForm.defaultProvider') }}</option>
                            <option v-for="p in providerList" :key="p.id" :value="p.id">{{ p.name }}</option>
                        </select>
                    </div>
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.model') }}</label>
                        <UInput
                            size="sm"
                            :ui="{ base: 'font-mono text-xs' }"
                            :aria-label="t('adminForm.model')"
                            v-model="form.model"
                            list="provider-models"
                            :placeholder="t('adminForm.modelIdPlaceholder')"
                            class="w-full"
                        />
                        <datalist id="provider-models">
                            <option v-for="m in selectedProviderModels" :key="m" :value="m" />
                        </datalist>
                    </div>
                </div>
                <div class="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.agentTemperature') }}</label>
                        <UInput
                            size="sm"
                            :ui="{ base: 'font-mono text-xs' }"
                            :aria-label="t('adminForm.agentTemperature')"
                            v-model.number="form.temperature"
                            type="number"
                            step="0.1"
                            min="0"
                            max="2"
                            placeholder="0.7"
                            class="w-full"
                        />
                    </div>
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.maxTokensOptional') }}</label>
                        <UInput
                            size="sm"
                            :ui="{ base: 'font-mono text-xs' }"
                            :aria-label="t('adminForm.maxTokensOptional')"
                            v-model.number="form.maxTokens"
                            type="number"
                            min="1"
                            :placeholder="t('adminForm.unlimitedPlaceholder')"
                            class="w-full"
                        />
                    </div>
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.maxStepsLabel') }}</label>
                        <UInput
                            size="sm"
                            :ui="{ base: 'font-mono text-xs' }"
                            :aria-label="t('adminForm.maxStepsLabel')"
                            v-model.number="form.maxSteps"
                            type="number"
                            min="1"
                            max="30"
                            placeholder="6"
                            class="w-full"
                        />
                    </div>
                </div>
                <div class="app-text-soft flex items-center gap-4 text-sm">
                    <label class="flex items-center gap-1.5">
                        <input v-model="form.enabled" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                        {{ t('adminForm.enable') }}
                    </label>
                    <label class="flex items-center gap-1.5">
                        <input v-model="form.selfConfig" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                        {{ t('adminForm.agentSelfConfigHint') }}
                    </label>
                </div>
                <div>
                    <p class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.agentBindSkill') }}</p>
                    <div class="flex flex-wrap gap-2">
                        <label
                            v-for="s in skillList"
                            :key="s.id"
                            class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold"
                            :class="form.skillIds.includes(s.id) ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                        >
                            <input v-model="form.skillIds" type="checkbox" :value="s.id" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                            {{ s.name }}
                        </label>
                    </div>
                </div>
                <div>
                    <p class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.agentBindTool') }}</p>
                    <div class="flex flex-wrap gap-2">
                        <!-- 循环变量命名为 tool 而非 t：避免遮蔽 i18n 的 t() 函数 -->
                        <label
                            v-for="tool in toolList"
                            :key="tool.id"
                            class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold"
                            :class="form.toolIds.includes(tool.id) ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                        >
                            <input v-model="form.toolIds" type="checkbox" :value="tool.id" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                            {{ tool.name }}
                            <span class="app-text-faint app-text-xxs">{{ tool.type === 'http' ? 'HTTP' : t('adminForm.builtinTag') }}</span>
                        </label>
                        <span v-if="!toolList.length" class="app-text-faint text-xs">{{ t('adminForm.agentNoTools') }}</span>
                    </div>
                </div>
                <div>
                    <p class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.agentBindKb') }}</p>
                    <div class="flex flex-wrap gap-2">
                        <label
                            v-for="kb in kbList"
                            :key="kb.id"
                            class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold"
                            :class="form.kbIds.includes(kb.id) ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                        >
                            <input v-model="form.kbIds" type="checkbox" :value="kb.id" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                            {{ kb.name }}
                        </label>
                        <span v-if="!kbList.length" class="app-text-faint text-xs">{{ t('adminForm.agentNoKb') }}</span>
                    </div>
                </div>
                <div>
                    <p class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.agentBindMcp') }}</p>
                    <div class="flex flex-wrap gap-2">
                        <label
                            v-for="m in mcpList"
                            :key="m.id"
                            class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold"
                            :class="form.mcpIds.includes(m.id) ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                        >
                            <input v-model="form.mcpIds" type="checkbox" :value="m.id" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                            {{ m.name }}
                        </label>
                        <span v-if="!mcpList.length" class="app-text-faint text-xs">{{ t('adminForm.agentNoMcp') }}</span>
                    </div>
                </div>
                <p v-if="formError" class="app-text-danger text-sm">{{ formError }}</p>
            </div>
            <template #footer>
                <UButton color="neutral" variant="ghost" :disabled="saving" @click="editing = null">{{ t('adminForm.cancel') }}</UButton>
                <UButton color="primary" variant="solid" :disabled="saving" @click="save">{{ t('adminForm.save') }}</UButton>
            </template>
        </AdminDrawer>

        <div v-if="loading" class="space-y-2">
            <USkeleton v-for="i in 3" :key="i" class="h-16 rounded-xl" />
        </div>
        <div v-else class="app-border-line app-bg-surface w-full overflow-x-auto rounded-xl border">
            <table
                class="[&_thead]:app-bg-surface-2 [&_thead]:text-xxs [&_thead]:app-text-muted [&_tbody_tr+tr]:app-border-line [&_tbody_tr:hover]:app-bg-surface-2 w-full border-collapse text-xs [&_tbody_tr+tr]:border-t [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap [&_thead]:font-bold"
            >
                <thead>
                    <tr>
                        <th>{{ t('adminForm.colAgent') }}</th>
                        <th>{{ t('adminForm.colModel') }}</th>
                        <th>{{ t('adminForm.colSkills') }}</th>
                        <th>{{ t('adminForm.colTools') }}</th>
                        <th>{{ t('adminForm.colKnowledge') }}</th>
                        <th>{{ t('adminForm.status') }}</th>
                        <th class="text-right">{{ t('adminForm.actions') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="a in agents" :key="a.id">
                        <td class="max-w-[22rem] overflow-hidden text-ellipsis whitespace-nowrap">
                            <p class="app-text-strong font-medium">
                                <span aria-hidden="true">{{ a.emoji || a.avatar || '🤖' }}</span> {{ a.name }}
                                <UBadge
                                    color="info"
                                    variant="soft"
                                    size="sm"
                                    v-if="a.selfConfig"
                                    class="ml-1 rounded-full"
                                    :title="t('adminForm.agentSelfConfigHint')"
                                >
                                    {{ t('adminForm.agentSelfConfigBadge') }}
                                </UBadge>
                            </p>
                            <p class="app-text-faint text-xs">{{ a.description }}</p>
                        </td>
                        <td class="app-text-muted max-w-[22rem] overflow-hidden font-mono text-xs text-ellipsis whitespace-nowrap">
                            {{ a.provider?.name ?? t('adminForm.defaultProvider') }} / {{ a.model }}
                        </td>
                        <td>
                            <UBadge color="neutral" variant="soft" size="xs" v-for="s in a.skills" :key="s.id" class="mr-1 rounded-full">{{ s.name }}</UBadge>
                            <span v-if="!a.skills?.length" class="app-text-faint">-</span>
                        </td>
                        <td>
                            <UBadge color="neutral" variant="soft" size="xs" v-for="tool in a.tools" :key="tool.id" class="mr-1 rounded-full">{{
                                tool.name
                            }}</UBadge>
                            <span v-if="!a.tools?.length" class="app-text-faint">-</span>
                        </td>
                        <td>
                            <UBadge color="neutral" variant="soft" size="xs" v-for="kb in a.knowledgeBases" :key="kb.id" class="mr-1 rounded-full">{{
                                kb.name
                            }}</UBadge>
                            <span v-if="!a.knowledgeBases?.length" class="app-text-faint">-</span>
                        </td>
                        <td>
                            <UBadge
                                color="neutral"
                                variant="soft"
                                size="sm"
                                :class="a.enabled ? 'app-bg-success-soft app-text-success' : 'app-bg-surface-3 app-text-muted'"
                                class="rounded-full"
                            >
                                {{ a.enabled ? t('common.enabled') : t('common.disabled') }}
                            </UBadge>
                        </td>
                        <td>
                            <div class="flex items-center justify-end gap-1">
                                <UButton color="primary" variant="soft" size="sm" @click="openEdit(a)">{{ t('adminForm.edit') }}</UButton>
                                <UButton color="error" variant="soft" size="sm" @click="remove(a.id)">{{ t('adminForm.delete') }}</UButton>
                            </div>
                        </td>
                    </tr>
                    <tr v-if="!agents.length">
                        <td colspan="7" class="whitespace-normal">
                            <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">🤖</span>
                                <p class="app-text-strong text-sm font-bold">{{ t('adminForm.agentEmpty') }}</p>
                                <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('adminForm.agentSubtitle') }}</p>
                                <div class="mt-2 flex gap-2">
                                    <UButton color="neutral" variant="outline" size="sm" @click="autoConfigModalOpen = true">
                                        <span aria-hidden="true">✨</span> {{ t('adminForm.agentAutoTitle') }}
                                    </UButton>
                                    <UButton color="primary" variant="solid" size="sm" @click="openCreate">{{ t('adminForm.agentNew') }}</UButton>
                                </div>
                            </div>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>

        <!-- AI Auto-Config Modal -->
        <UModal v-model:open="autoConfigModalOpen" :title="t('adminForm.agentAutoTitle')">
            <template #body>
                <p class="app-text-muted mb-3 text-xs">
                    {{ t('adminForm.agentAutoDesc') }}
                </p>
                <UTextarea
                    size="sm"
                    :aria-label="t('adminForm.agentAutoTitle')"
                    v-model="autoConfigPrompt"
                    :rows="4"
                    :placeholder="t('adminForm.agentAutoPlaceholder')"
                />
                <p v-if="autoConfigError" class="app-text-danger mt-2 text-xs">{{ autoConfigError }}</p>
            </template>
            <template #footer>
                <UButton color="neutral" variant="ghost" :disabled="autoConfigLoading" @click="autoConfigModalOpen = false">
                    {{ t('adminForm.cancel') }}
                </UButton>
                <UButton color="primary" variant="solid" :disabled="autoConfigLoading || !autoConfigPrompt.trim()" @click="handleAutoConfig">
                    <span v-if="autoConfigLoading" class="animate-spin">🔄</span>
                    <span>{{ autoConfigLoading ? t('adminForm.agentAutoGenerating') : t('adminForm.agentAutoGenerate') }}</span>
                </UButton>
            </template>
        </UModal>
    </div>
</template>
