<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { adminQueries } from '~/lib/admin-queries';
import type { AdminMcpItem as McpItem, AdminMcpTool as McpTool } from '~/types/admin';
const { confirmDialog } = useConfirm();

const { t } = useI18n();
const queryClient = useQueryClient();

const serversQuery = useQuery(adminQueries.mcpList());
const servers = computed<McpItem[]>(() => (serversQuery.isError.value ? [] : (serversQuery.data.value ?? [])));
const loading = computed(() => serversQuery.isPending.value && !serversQuery.data.value);
const editing = ref<Partial<McpItem> | null>(null);
const formError = ref('');
/** 列表级错误（加载/切换/删除失败时提示） */
const listError = ref('');
const toolResult = ref<Record<string, { ok: boolean; message: string; tools: McpTool[] }>>({});
/** 保存中标记：防止重复提交并在请求期间禁用按钮 */
const saving = ref(false);

const form = reactive({
    name: '',
    url: '',
    transport: 'http',
    headersText: '{}',
    enabled: true,
});

watch(
    () => serversQuery.error.value,
    (err) => {
        if (err) listError.value = extractApiError(err, t('adminForm.loadFailed'));
    },
    { immediate: true },
);

async function invalidateMcp() {
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.mcpServers.all });
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.agents.all });
}

function reload() {
    void serversQuery.refetch();
}

function openCreate() {
    editing.value = {};
    Object.assign(form, { name: '', url: '', transport: 'http', headersText: '{}', enabled: true });
    formError.value = '';
}

function openEdit(s: McpItem) {
    editing.value = s;
    Object.assign(form, {
        name: s.name,
        url: s.url,
        transport: s.transport,
        headersText: JSON.stringify(s.headers ?? {}, null, 2),
        enabled: s.enabled,
    });
    formError.value = '';
}

async function save() {
    if (saving.value) return;
    let headers: Record<string, string>;
    try {
        headers = JSON.parse(form.headersText || '{}');
    } catch {
        formError.value = t('adminForm.mcpInvalidHeaders');
        return;
    }
    // 合法 JSON 但形状不对同样会毁掉配置：服务端 normalizeMcpHeaders 会 400，但那句是中文原文，
    // 英文界面读不到可本地化的信息；tools 表单早有同款本地预检，这里补齐（数组/非字符串值一并挡）
    if (!headers || typeof headers !== 'object' || Array.isArray(headers) || Object.values(headers).some((v) => typeof v !== 'string')) {
        formError.value = t('adminForm.mcpInvalidHeaders');
        return;
    }
    if (!form.name.trim() || !form.url.trim()) {
        formError.value = t('adminForm.requiredName');
        return;
    }
    formError.value = '';
    saving.value = true;
    try {
        // 显式列出字段：此前的 { ...form, headers } 会把编辑器原文 headersText 一起发上去
        const body = { name: form.name, url: form.url, transport: form.transport, enabled: form.enabled, headers };
        if (editing.value?.id) {
            await $fetch(`/api/admin/mcp-servers/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body });
        } else {
            await $fetch('/api/admin/mcp-servers', { method: 'POST', body });
        }
        editing.value = null;
        await invalidateMcp();
        reload();
    } catch (e) {
        formError.value = extractApiError(e, t('adminForm.saveFailed'));
    } finally {
        saving.value = false;
    }
}

async function listTools(s: McpItem) {
    toolResult.value[s.id] = { ok: true, message: t('adminForm.mcpConnecting'), tools: [] };
    try {
        const res = await $fetch<{ ok: boolean; message?: string; tools: McpTool[] }>(`/api/admin/mcp-servers/${encodeURIComponent(s.id)}/tools`);
        toolResult.value[s.id] = {
            ok: res.ok,
            message: res.ok ? t('adminForm.mcpToolsFound', { count: res.tools.length }) : (res.message ?? t('adminForm.mcpConnectFailed')),
            tools: res.tools ?? [],
        };
    } catch (e) {
        // 接口报错时也要落一个结果，否则文案会永久停在「连接中…」
        toolResult.value[s.id] = { ok: false, message: extractApiError(e, t('adminForm.mcpConnectFailed')), tools: [] };
    }
}

/**
 * 模板内安全读取探测结果（避免索引可能未定义）。
 */
function toolInfo(s: McpItem): { ok: boolean; message: string; tools: McpTool[] } {
    return toolResult.value[s.id] ?? { ok: true, message: '', tools: [] };
}

async function toggle(s: McpItem) {
    listError.value = '';
    try {
        await $fetch(`/api/admin/mcp-servers/${encodeURIComponent(s.id)}`, { method: 'PATCH', body: { enabled: !s.enabled } });
        await invalidateMcp();
    } catch (e) {
        listError.value = extractApiError(e, t('adminForm.operationFailed'));
    }
}

async function remove(id: string) {
    if (!(await confirmDialog(t('adminForm.mcpDeleteConfirm')))) return;
    listError.value = '';
    try {
        await $fetch(`/api/admin/mcp-servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await invalidateMcp();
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
        <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('adminForm.mcpTitle') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.mcpSubtitle') }}</p>
            </div>
            <UButton color="primary" variant="solid" size="sm" @click="openCreate">{{ t('adminForm.mcpNew') }}</UButton>
        </div>

        <AdminDrawer :open="editing !== null" :title="editing?.id ? t('common.edit') : t('adminForm.mcpNew')" @close="editing = null">
            <div class="space-y-3">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <UInput size="sm" :aria-label="t('adminForm.mcpNamePlaceholder')" v-model="form.name" :placeholder="t('adminForm.mcpNamePlaceholder')" />
                    <select
                        v-model="form.transport"
                        :aria-label="t('adminForm.mcpTransport')"
                        class="app-border-line app-bg-surface app-text-strong w-full rounded-md border px-3 py-2 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                    >
                        <option value="http">Streamable HTTP</option>
                        <option value="sse">SSE</option>
                    </select>
                </div>
                <UInput
                    size="sm"
                    :ui="{ base: 'font-mono text-xs' }"
                    :aria-label="t('adminForm.mcpUrlPlaceholder')"
                    v-model="form.url"
                    :placeholder="t('adminForm.mcpUrlPlaceholder')"
                    class="w-full"
                />
                <UTextarea
                    size="sm"
                    :ui="{ base: 'font-mono text-xs' }"
                    :aria-label="t('adminForm.mcpHeadersLabel')"
                    v-model="form.headersText"
                    :rows="2"
                    class="w-full"
                    :placeholder="t('adminForm.mcpHeadersPlaceholder')"
                />
                <label class="app-text-soft flex items-center gap-1.5 text-sm"
                    ><input v-model="form.enabled" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                    {{ t('adminForm.enable') }}</label
                >
                <p v-if="formError" class="app-text-danger">{{ formError }}</p>
            </div>
            <template #footer>
                <UButton color="neutral" variant="ghost" :disabled="saving" @click="editing = null">{{ t('adminForm.cancel') }}</UButton>
                <UButton color="primary" variant="solid" size="sm" :disabled="saving" @click="save">
                    {{ t('adminForm.save') }}
                </UButton>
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
                        <th>{{ t('adminForm.colMcpServer') }}</th>
                        <th>{{ t('adminForm.mcpTransport') }}</th>
                        <th>{{ t('adminForm.status') }}</th>
                        <th class="text-right">{{ t('adminForm.actions') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <template v-for="s in servers" :key="s.id">
                        <tr>
                            <td class="max-w-[22rem] overflow-hidden text-ellipsis whitespace-nowrap">
                                <p class="app-text-strong font-medium">{{ s.name }}</p>
                                <p class="app-text-faint font-mono text-xs">{{ s.url }}</p>
                                <p v-if="toolInfo(s).message" class="mt-1 text-xs" :class="toolInfo(s).ok ? 'app-text-muted' : 'app-text-danger'">
                                    {{ toolInfo(s).message }}
                                </p>
                            </td>
                            <td>
                                <UBadge color="neutral" variant="soft" size="xs" class="rounded-full uppercase">{{ s.transport }}</UBadge>
                            </td>
                            <td>
                                <button
                                    role="switch"
                                    type="button"
                                    :class="s.enabled ? 'app-bg-brand' : 'app-bg-surface-3'"
                                    class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-0 transition-colors"
                                    :aria-checked="s.enabled"
                                    :aria-label="t('adminForm.enable')"
                                    :title="s.enabled ? t('common.enabled') : t('common.disabled')"
                                    @click="toggle(s)"
                                />
                            </td>
                            <td>
                                <div class="flex items-center justify-end gap-1">
                                    <UButton color="neutral" variant="ghost" size="sm" @click="listTools(s)">
                                        {{ t('adminForm.mcpListTools') }}
                                    </UButton>
                                    <UButton color="primary" variant="soft" size="sm" @click="openEdit(s)">{{ t('adminForm.edit') }}</UButton>
                                    <UButton color="error" variant="soft" size="sm" @click="remove(s.id)">{{ t('adminForm.delete') }}</UButton>
                                </div>
                            </td>
                        </tr>
                        <tr v-if="toolInfo(s).tools?.length">
                            <td colspan="4" class="app-bg-surface-2 whitespace-normal">
                                <div class="flex flex-wrap gap-2">
                                    <UBadge
                                        color="neutral"
                                        variant="soft"
                                        size="xs"
                                        v-for="tool in toolInfo(s).tools"
                                        :key="tool.name"
                                        :title="tool.description"
                                        class="rounded-full font-mono"
                                    >
                                        {{ tool.name }}
                                    </UBadge>
                                </div>
                            </td>
                        </tr>
                    </template>
                    <tr v-if="!servers.length">
                        <td colspan="4" class="whitespace-normal">
                            <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">🔌</span>
                                <p class="app-text-strong text-sm font-bold">{{ t('adminForm.mcpEmpty') }}</p>
                                <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('adminForm.mcpSubtitle') }}</p>
                            </div>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>
</template>
