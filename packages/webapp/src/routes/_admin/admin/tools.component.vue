<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { adminQueries } from '~/lib/admin-queries';
import type { AdminToolItem as ToolItem } from '~/types/admin';
const { confirmDialog } = useConfirm();

const { t } = useI18n();
const queryClient = useQueryClient();

/** 占位符里的示例属于代码片段，不参与翻译（放进 locale 会被 vue-i18n 当成插值语法报错） */
const PARAMS_SAMPLE = '[{"name":"city","type":"string","description":"City","required":true}]';
const HEADERS_SAMPLE = '{"Authorization": "Bearer xxx"}';

const toolsQuery = useQuery(adminQueries.toolsList());
const tools = computed<ToolItem[]>(() => (toolsQuery.isError.value ? [] : (toolsQuery.data.value ?? [])));
const loading = computed(() => toolsQuery.isPending.value && !toolsQuery.data.value);
const editing = ref<Partial<ToolItem> | null>(null);
const formError = ref('');
/** 列表级错误（切换/删除失败时提示，避免静默） */
const listError = ref('');
/** 保存中标记：防止重复提交并在请求期间禁用按钮 */
const saving = ref(false);

const form = reactive({
    name: '',
    description: '',
    type: 'builtin_time',
    enabled: true,
    url: '',
    method: 'GET',
    headersText: '{}',
    parametersText: '[]',
    bodyTemplate: '',
});

watch(
    () => toolsQuery.error.value,
    (err) => {
        if (err) listError.value = extractApiError(err, t('adminForm.loadFailed'));
    },
    { immediate: true },
);

async function invalidateTools() {
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.tools.all });
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.agents.all });
}

function reload() {
    void toolsQuery.refetch();
}

function buildConfig(): Record<string, unknown> | null {
    if (form.type !== 'http') return {};
    let headers: Record<string, string> = {};
    let parameters: unknown[] = [];
    try {
        headers = JSON.parse(form.headersText || '{}');
        parameters = JSON.parse(form.parametersText || '[]');
    } catch {
        formError.value = t('adminForm.toolInvalidJson');
        return null;
    }
    // 合法 JSON 但类型不对同样会毁掉工具：服务端对 parameters 做 for...of、对 headers 做展开，
    // 非数组/非对象会让该工具在每次对话执行时抛错
    if (!Array.isArray(parameters) || !headers || typeof headers !== 'object' || Array.isArray(headers)) {
        formError.value = t('adminForm.toolInvalidJson');
        return null;
    }
    return {
        url: form.url,
        method: form.method,
        headers,
        parameters,
        ...(form.bodyTemplate ? { bodyTemplate: form.bodyTemplate } : {}),
    };
}

function openCreate() {
    editing.value = {};
    Object.assign(form, {
        name: '',
        description: '',
        type: 'builtin_time',
        enabled: true,
        url: '',
        method: 'GET',
        headersText: '{}',
        parametersText: '[]',
        bodyTemplate: '',
    });
    formError.value = '';
}

function openEdit(tool: ToolItem) {
    editing.value = tool;
    const config = (tool.config ?? {}) as {
        url?: string;
        method?: string;
        headers?: Record<string, string>;
        bodyTemplate?: string;
        parameters?: unknown[];
    };
    Object.assign(form, {
        name: tool.name,
        description: tool.description,
        type: tool.type,
        enabled: tool.enabled,
        url: config.url ?? '',
        method: config.method ?? 'GET',
        headersText: JSON.stringify(config.headers ?? {}, null, 2),
        parametersText: JSON.stringify(config.parameters ?? [], null, 2),
        bodyTemplate: config.bodyTemplate ?? '',
    });
    formError.value = '';
}

async function save() {
    if (saving.value) return;
    formError.value = '';
    const config = buildConfig();
    if (config === null) return;
    if (!form.name.trim()) {
        formError.value = t('adminForm.requiredName');
        return;
    }
    const body = {
        name: form.name,
        description: form.description,
        type: form.type,
        enabled: form.enabled,
        config,
    };
    saving.value = true;
    try {
        if (editing.value?.id) {
            await $fetch(`/api/admin/tools/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body });
        } else {
            await $fetch('/api/admin/tools', { method: 'POST', body });
        }
        editing.value = null;
        await invalidateTools();
        reload();
    } catch (e) {
        formError.value = extractApiError(e, t('adminForm.saveFailed'));
    } finally {
        saving.value = false;
    }
}

async function toggle(tool: ToolItem) {
    listError.value = '';
    try {
        await $fetch(`/api/admin/tools/${encodeURIComponent(tool.id)}`, { method: 'PATCH', body: { enabled: !tool.enabled } });
        await invalidateTools();
    } catch (e) {
        listError.value = extractApiError(e, t('adminForm.operationFailed'));
    }
}

async function remove(id: string) {
    if (!(await confirmDialog(t('adminForm.toolDeleteConfirm')))) return;
    listError.value = '';
    try {
        await $fetch(`/api/admin/tools/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await invalidateTools();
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
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('adminForm.toolTitle') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">
                    {{ t('adminForm.toolSubtitle') }}
                </p>
            </div>
            <UButton color="primary" variant="solid" size="sm" @click="openCreate">
                {{ t('adminForm.toolNew') }}
            </UButton>
        </div>

        <AdminDrawer
            :open="editing !== null"
            :title="editing?.id ? t('common.edit') : t('adminForm.toolNew')"
            width-class="sm:max-w-2xl"
            @close="editing = null"
        >
            <div class="space-y-3">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <UInput size="sm" :aria-label="t('adminForm.toolNamePlaceholder')" v-model="form.name" :placeholder="t('adminForm.toolNamePlaceholder')" />
                    <select
                        v-model="form.type"
                        :aria-label="t('adminForm.colType')"
                        class="app-border-line app-bg-surface app-text-strong w-full rounded-md border px-3 py-2 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                    >
                        <option value="builtin_time">{{ t('adminForm.toolTypeBuiltin') }}</option>
                        <option value="http">{{ t('adminForm.toolTypeHttp') }}</option>
                    </select>
                </div>
                <UInput
                    size="sm"
                    :aria-label="t('adminForm.toolDescPlaceholder')"
                    v-model="form.description"
                    :placeholder="t('adminForm.toolDescPlaceholder')"
                />

                <template v-if="form.type === 'http'">
                    <div class="grid grid-cols-1 gap-3 sm:grid-cols-[6rem_1fr]">
                        <select
                            v-model="form.method"
                            :aria-label="t('adminForm.selectMethod')"
                            class="app-border-line app-bg-surface app-text-strong w-full rounded-md border px-3 py-2 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                        >
                            <option>GET</option>
                            <option>POST</option>
                            <option>PUT</option>
                            <option>DELETE</option>
                        </select>
                        <UInput
                            size="sm"
                            :ui="{ base: 'font-mono text-xs' }"
                            :aria-label="t('adminForm.toolUrlPlaceholder')"
                            v-model="form.url"
                            :placeholder="t('adminForm.toolUrlPlaceholder')"
                            class="w-full"
                        />
                    </div>
                    <UTextarea
                        size="sm"
                        :ui="{ base: 'font-mono text-xs' }"
                        :aria-label="t('adminForm.toolParamsLabel')"
                        v-model="form.parametersText"
                        :rows="4"
                        class="w-full"
                        :placeholder="`${t('adminForm.toolParamsLabel')}${PARAMS_SAMPLE}`"
                    />
                    <UTextarea
                        size="sm"
                        :ui="{ base: 'font-mono text-xs' }"
                        :aria-label="t('adminForm.toolHeadersLabel')"
                        v-model="form.headersText"
                        :rows="2"
                        class="w-full"
                        :placeholder="`${t('adminForm.toolHeadersLabel')}${HEADERS_SAMPLE}`"
                    />
                    <UTextarea
                        size="sm"
                        :ui="{ base: 'font-mono text-xs' }"
                        :aria-label="t('adminForm.toolBodyPlaceholder')"
                        v-if="form.method !== 'GET'"
                        v-model="form.bodyTemplate"
                        :rows="2"
                        class="w-full"
                        :placeholder="t('adminForm.toolBodyPlaceholder')"
                    />
                </template>

                <label class="app-text-soft flex items-center gap-1.5 text-sm">
                    <input v-model="form.enabled" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" /> {{ t('adminForm.enable') }}
                </label>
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
                        <th>{{ t('adminForm.colTool') }}</th>
                        <th>{{ t('adminForm.colType') }}</th>
                        <th>{{ t('adminForm.status') }}</th>
                        <th class="text-right">{{ t('adminForm.actions') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <!-- 循环变量命名为 tool 而非 t：避免遮蔽 i18n 的 t() 函数 -->
                    <tr v-for="tool in tools" :key="tool.id">
                        <td class="max-w-[22rem] overflow-hidden text-ellipsis whitespace-nowrap">
                            <p class="app-text-strong font-medium">{{ tool.name }}</p>
                            <p class="app-text-faint text-xs">{{ tool.description }}</p>
                        </td>
                        <td>
                            <UBadge
                                color="neutral"
                                variant="soft"
                                size="sm"
                                :class="tool.type === 'http' ? 'app-bg-info-soft app-text-info' : 'app-bg-surface-3 app-text-muted'"
                                class="rounded-full"
                            >
                                {{ tool.type === 'http' ? 'HTTP' : t('adminForm.builtinTag') }}
                            </UBadge>
                        </td>
                        <td>
                            <button
                                role="switch"
                                type="button"
                                :class="tool.enabled ? 'app-bg-brand' : 'app-bg-surface-3'"
                                class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-0 transition-colors"
                                :aria-checked="tool.enabled"
                                :aria-label="t('adminForm.enable')"
                                :title="tool.enabled ? t('common.enabled') : t('common.disabled')"
                                @click="toggle(tool)"
                            />
                        </td>
                        <td>
                            <div class="flex items-center justify-end gap-1">
                                <UButton color="primary" variant="soft" size="sm" @click="openEdit(tool)">{{ t('adminForm.edit') }}</UButton>
                                <UButton color="error" variant="soft" size="sm" @click="remove(tool.id)">{{ t('adminForm.delete') }}</UButton>
                            </div>
                        </td>
                    </tr>
                    <tr v-if="!tools.length">
                        <td colspan="4" class="whitespace-normal">
                            <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">🛠️</span>
                                <p class="app-text-strong text-sm font-bold">{{ t('adminForm.toolEmpty') }}</p>
                                <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('adminForm.toolSubtitle') }}</p>
                            </div>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>
</template>
