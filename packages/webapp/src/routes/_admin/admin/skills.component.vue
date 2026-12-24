<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { adminQueries } from '~/lib/admin-queries';
import type { AdminSkillItem as SkillItem } from '~/types/admin';
const { confirmDialog } = useConfirm();

const { t } = useI18n();
const queryClient = useQueryClient();

const skillsQuery = useQuery(adminQueries.skillsList());
const skills = computed<SkillItem[]>(() => (skillsQuery.isError.value ? [] : (skillsQuery.data.value ?? [])));
const loading = computed(() => skillsQuery.isPending.value && !skillsQuery.data.value);
const error = ref('');
const editing = ref<Partial<SkillItem> | null>(null);
const formError = ref('');
const { success, flashSuccess } = useFlashSuccess();
const saving = ref(false);

const form = reactive({
    name: '',
    description: '',
    instructions: '',
    enabled: true,
});

/**
 * 列表级错误提示（表单错误仍走 formError，避免互相覆盖）
 */
function fail(e: unknown, fallback = t('adminForm.operationFailed')) {
    success.value = '';
    error.value = extractApiError(e, fallback);
}

watch(
    () => skillsQuery.error.value,
    (err) => {
        if (err) error.value = extractApiError(err, t('adminForm.skillLoadFailed'));
    },
    { immediate: true },
);

/** 写操作完成后失效技能列表缓存（保留当前页与筛选条件下的其他域） */
async function invalidateSkills() {
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.skills.all });
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.agents.all });
}

function reload() {
    void skillsQuery.refetch();
}

function openCreate() {
    editing.value = {};
    Object.assign(form, { name: '', description: '', instructions: '', enabled: true });
    formError.value = '';
}

function openEdit(skill: SkillItem) {
    editing.value = skill;
    Object.assign(form, {
        name: skill.name,
        description: skill.description,
        instructions: skill.instructions,
        enabled: skill.enabled,
    });
    formError.value = '';
}

async function save() {
    if (saving.value) return;
    if (!form.name.trim()) {
        formError.value = t('adminForm.requiredName');
        return;
    }
    saving.value = true;
    formError.value = '';
    try {
        const body = {
            name: form.name,
            description: form.description,
            instructions: form.instructions,
            enabled: form.enabled,
        };
        if (editing.value?.id) {
            await $fetch(`/api/admin/skills/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body });
        } else {
            await $fetch('/api/admin/skills', { method: 'POST', body });
        }
        editing.value = null;
        flashSuccess(t('adminForm.savedOk'));
        await invalidateSkills();
        reload();
    } catch (e) {
        formError.value = extractApiError(e, t('adminForm.saveFailed'));
    } finally {
        saving.value = false;
    }
}

async function toggle(skill: SkillItem) {
    error.value = '';
    try {
        await $fetch(`/api/admin/skills/${encodeURIComponent(skill.id)}`, { method: 'PATCH', body: { enabled: !skill.enabled } });
        await invalidateSkills();
    } catch (e) {
        fail(e, t('adminForm.skillToggleFailed'));
    }
}

async function remove(id: string) {
    if (!(await confirmDialog(t('adminForm.skillDeleteConfirm')))) return;
    error.value = '';
    try {
        await $fetch(`/api/admin/skills/${encodeURIComponent(id)}`, { method: 'DELETE' });
        flashSuccess(t('adminForm.deletedOk'));
        await invalidateSkills();
        reload();
    } catch (e) {
        fail(e, t('adminForm.deleteFailed'));
    }
}
</script>

<template>
    <div class="space-y-6">
        <UAlert color="error" variant="soft" v-if="error"
            ><template #description
                >{{ error }} <button type="button" class="ml-2 underline hover:no-underline" @click="reload">{{ t('common.retry') }}</button></template
            ></UAlert
        >
        <UAlert color="success" variant="soft" v-if="success"
            ><template #description>{{ success }}</template></UAlert
        >
        <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('adminForm.skillTitle') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.skillSubtitle') }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <UButton color="primary" variant="solid" size="sm" @click="openCreate">{{ t('adminForm.skillNew') }}</UButton>
            </div>
        </div>

        <AdminDrawer :open="editing !== null" :title="editing?.id ? t('common.edit') : t('adminForm.skillNew')" @close="editing = null">
            <div class="space-y-3">
                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <UInput
                        size="sm"
                        :aria-label="t('adminForm.skillNamePlaceholder')"
                        v-model="form.name"
                        :placeholder="t('adminForm.skillNamePlaceholder')"
                    />
                    <UInput
                        size="sm"
                        :aria-label="t('adminForm.skillDescriptionPlaceholder')"
                        v-model="form.description"
                        :placeholder="t('adminForm.skillDescriptionPlaceholder')"
                    />
                </div>
                <UTextarea
                    size="sm"
                    :aria-label="t('adminForm.skillInstructionsPlaceholder')"
                    v-model="form.instructions"
                    :rows="8"
                    :placeholder="t('adminForm.skillInstructionsPlaceholder')"
                />
                <label class="app-text-soft flex items-center gap-1.5 text-sm">
                    <input v-model="form.enabled" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" /> {{ t('adminForm.enable') }}
                </label>
                <p v-if="formError" class="app-text-danger">{{ formError }}</p>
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
                        <th>{{ t('adminForm.colSkill') }}</th>
                        <th>{{ t('adminForm.skillColInstructions') }}</th>
                        <th>{{ t('adminForm.status') }}</th>
                        <th class="text-right">{{ t('adminForm.actions') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="s in skills" :key="s.id">
                        <td>
                            <p class="app-text-strong font-medium">{{ s.name }}</p>
                            <p class="app-text-faint text-xs">{{ s.description }}</p>
                        </td>
                        <td class="max-w-[22rem] overflow-hidden text-ellipsis whitespace-nowrap">
                            <p class="app-text-muted text-xs">{{ s.instructions || t('adminForm.skillInstructionsEmpty') }}</p>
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
                                <UButton color="primary" variant="soft" size="sm" @click="openEdit(s)">{{ t('adminForm.edit') }}</UButton>
                                <UButton color="error" variant="soft" size="sm" @click="remove(s.id)">{{ t('adminForm.delete') }}</UButton>
                            </div>
                        </td>
                    </tr>
                    <tr v-if="!skills.length">
                        <td colspan="4" class="whitespace-normal">
                            <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">🧩</span>
                                <p class="app-text-strong text-sm font-bold">{{ t('adminForm.skillEmpty') }}</p>
                                <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('adminForm.skillSubtitle') }}</p>
                            </div>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>
</template>
