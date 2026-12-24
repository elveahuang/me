<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { adminQueries } from '~/lib/admin-queries';
import type { AdminProviderItem as ProviderItem } from '~/types/admin';
const { confirmDialog } = useConfirm();

const { t } = useI18n();
const queryClient = useQueryClient();

const providersQuery = useQuery(adminQueries.providersList());
const providers = computed<ProviderItem[]>(() => (providersQuery.isError.value ? [] : (providersQuery.data.value ?? [])));
const loading = computed(() => providersQuery.isPending.value && !providersQuery.data.value);
const editing = ref<Partial<ProviderItem> | null>(null);
const modelsText = ref('');
const testResult = ref<Record<string, string>>({});
const error = ref('');
const { success, flashSuccess } = useFlashSuccess();
const saving = ref(false);

const form = reactive({
    name: '',
    baseUrl: '',
    apiKey: '',
    enabled: true,
    isDefault: false,
});

/** 失败提示统一走这里：本页所有请求都可能因网络或服务端校验失败 */
function fail(e: unknown, fallback = t('adminForm.operationFailed')) {
    success.value = '';
    error.value = extractApiError(e, fallback);
}

watch(
    () => providersQuery.error.value,
    (err) => {
        if (err) fail(err, t('adminForm.providerLoadFailed'));
    },
    { immediate: true },
);

async function invalidateProviders() {
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.providers.all });
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.agents.all });
}

function reload() {
    void providersQuery.refetch();
}

function openCreate() {
    editing.value = {};
    Object.assign(form, { name: '', baseUrl: 'https://api.deepseek.com/v1', apiKey: '', enabled: true, isDefault: false });
    modelsText.value = '';
    error.value = '';
}

function openEdit(p: ProviderItem) {
    editing.value = p;
    Object.assign(form, {
        name: p.name,
        baseUrl: p.baseUrl,
        apiKey: p.apiKey,
        enabled: p.enabled,
        isDefault: p.isDefault,
    });
    modelsText.value = (p.models ?? []).join('\n');
    error.value = '';
}

async function save() {
    if (saving.value) return;
    if (!form.name.trim()) {
        fail(new Error(t('adminForm.requiredName')));
        return;
    }
    if (!form.baseUrl.trim()) {
        fail(new Error(t('adminForm.needUrl')));
        return;
    }
    saving.value = true;
    error.value = '';
    try {
        const body = {
            ...form,
            name: form.name.trim(),
            baseUrl: form.baseUrl.trim(),
            models: modelsText.value
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
        };
        if (editing.value?.id) {
            await $fetch(`/api/admin/providers/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body });
        } else {
            await $fetch('/api/admin/providers', { method: 'POST', body });
        }
        editing.value = null;
        flashSuccess(t('adminForm.savedOk'));
        await invalidateProviders();
        reload();
    } catch (e) {
        fail(e, t('adminForm.saveFailed'));
    } finally {
        saving.value = false;
    }
}

async function test(p: ProviderItem) {
    testResult.value[p.id] = t('adminForm.providerTesting');
    try {
        const res = await $fetch<{ ok: boolean; message: string }>(`/api/admin/providers/${encodeURIComponent(p.id)}/test`, {
            method: 'POST',
        });
        testResult.value[p.id] = res.message;
        await invalidateProviders();
        reload();
    } catch (e) {
        // 测试接口本身报错时也要给出结果，否则「测试中…」会永久停留
        testResult.value[p.id] = extractApiError(e, t('adminForm.providerTestFailed'));
    }
}

async function toggle(p: ProviderItem) {
    error.value = '';
    try {
        await $fetch(`/api/admin/providers/${encodeURIComponent(p.id)}`, { method: 'PATCH', body: { enabled: !p.enabled } });
        await invalidateProviders();
    } catch (e) {
        fail(e, t('adminForm.providerToggleFailed'));
    }
}

async function remove(id: string) {
    if (!(await confirmDialog(t('adminForm.providerDeleteConfirm')))) return;
    error.value = '';
    try {
        await $fetch(`/api/admin/providers/${encodeURIComponent(id)}`, { method: 'DELETE' });
        flashSuccess(t('adminForm.deletedOk'));
        await invalidateProviders();
        reload();
    } catch (e) {
        fail(e, t('adminForm.deleteFailed'));
    }
}
</script>

<template>
    <div>
        <UAlert color="error" variant="soft" v-if="error" class="mb-4"
            ><template #description
                >{{ error }} <button type="button" class="ml-2 underline hover:no-underline" @click="reload">{{ t('common.retry') }}</button></template
            ></UAlert
        >
        <UAlert color="success" variant="soft" v-if="success" class="mb-4"
            ><template #description>{{ success }}</template></UAlert
        >
        <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('adminForm.providerTitle') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.providerSubtitle') }}</p>
            </div>
            <UButton color="primary" variant="solid" size="sm" @click="openCreate">
                {{ t('adminForm.providerNew') }}
            </UButton>
        </div>

        <AdminDrawer :open="editing !== null" :title="editing?.id ? t('common.edit') : t('adminForm.providerNew')" @close="editing = null">
            <div class="space-y-3">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <UInput
                        size="sm"
                        :aria-label="t('adminForm.providerNamePlaceholder')"
                        v-model="form.name"
                        :placeholder="t('adminForm.providerNamePlaceholder')"
                    />
                    <UInput
                        size="sm"
                        :aria-label="t('adminForm.providerBaseUrlPlaceholder')"
                        v-model="form.baseUrl"
                        :placeholder="t('adminForm.providerBaseUrlPlaceholder')"
                    />
                </div>
                <UInput
                    size="sm"
                    :aria-label="t('adminForm.providerApiKey')"
                    v-model="form.apiKey"
                    :placeholder="
                        editing?.id
                            ? t('adminForm.providerApiKeyKeep', { mask: form.apiKey || t('adminForm.providerApiKeyUnset') })
                            : t('adminForm.providerApiKey')
                    "
                />
                <UTextarea
                    size="sm"
                    :ui="{ base: 'font-mono text-xs' }"
                    :aria-label="t('adminForm.providerModelsPlaceholder')"
                    v-model="modelsText"
                    :rows="3"
                    :placeholder="t('adminForm.providerModelsPlaceholder')"
                    class="w-full"
                />
                <div class="app-text-soft flex items-center gap-4 text-sm">
                    <label class="flex items-center gap-1"
                        ><input v-model="form.enabled" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                        {{ t('adminForm.enable') }}</label
                    >
                    <label class="flex items-center gap-1"
                        ><input v-model="form.isDefault" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                        {{ t('adminForm.providerIsDefault') }}</label
                    >
                </div>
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
                        <th>{{ t('adminForm.provider') }}</th>
                        <th>{{ t('adminForm.colBaseUrl') }}</th>
                        <th>{{ t('adminForm.colApiKey') }}</th>
                        <th>{{ t('adminForm.providerModelCount') }}</th>
                        <th>{{ t('adminForm.status') }}</th>
                        <th class="text-right">{{ t('adminForm.actions') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="p in providers" :key="p.id">
                        <td>
                            <p class="app-text-strong font-medium">
                                {{ p.name }}
                                <UBadge color="success" variant="soft" size="sm" v-if="p.isDefault" class="ml-1 rounded-full">{{
                                    t('adminForm.providerDefaultBadge')
                                }}</UBadge>
                            </p>
                            <p v-if="testResult[p.id]" class="app-text-faint mt-0.5 text-xs">{{ testResult[p.id] }}</p>
                        </td>
                        <td class="app-text-muted max-w-[22rem] overflow-hidden font-mono text-xs text-ellipsis whitespace-nowrap">{{ p.baseUrl }}</td>
                        <td class="app-text-muted max-w-[22rem] overflow-hidden font-mono text-xs text-ellipsis whitespace-nowrap">
                            {{ p.apiKey || t('adminForm.providerApiKeyUnset') }}
                        </td>
                        <td class="app-text-muted tabular-nums">{{ p.models?.length ?? 0 }}</td>
                        <td>
                            <button
                                role="switch"
                                type="button"
                                :class="p.enabled ? 'app-bg-brand' : 'app-bg-surface-3'"
                                class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-0 transition-colors"
                                :aria-checked="p.enabled"
                                :aria-label="t('adminForm.enable')"
                                :title="p.enabled ? t('common.enabled') : t('common.disabled')"
                                @click="toggle(p)"
                            />
                        </td>
                        <td>
                            <div class="flex items-center justify-end gap-1">
                                <UButton color="neutral" variant="ghost" size="sm" @click="test(p)">{{ t('adminForm.providerTest') }}</UButton>
                                <UButton color="primary" variant="soft" size="sm" @click="openEdit(p)">{{ t('adminForm.edit') }}</UButton>
                                <UButton color="error" variant="soft" size="sm" @click="remove(p.id)">{{ t('adminForm.delete') }}</UButton>
                            </div>
                        </td>
                    </tr>
                    <!-- 空态只在「加载完成、没有供应商、也没有报错」时出现：条件写成 providers.length 会把空提示挂到有数据的表尾，
                         失败时若也渲染它，「暂无供应商」会把接口故障读成真的没数据 -->
                    <tr v-if="!providers.length && !error">
                        <td colspan="6" class="whitespace-normal">
                            <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">🛰️</span>
                                <p class="app-text-strong text-sm font-bold">{{ t('adminForm.providerEmpty') }}</p>
                                <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('adminForm.providerSubtitle') }}</p>
                            </div>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>
</template>
