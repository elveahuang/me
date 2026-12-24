<script setup lang="ts">
import {
    BULLETIN_LEVELS,
    BULLETIN_POSITIONS,
    bulletinWindowText,
    dateInputToBoundary,
    extractApiError,
    isBulletinActive,
    isoToDateInput,
    presetText,
    type BulletinRecord,
} from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { adminQueries } from '~/lib/admin-queries';
const { confirmDialog } = useConfirm();

const { t, locale } = useI18n();
const queryClient = useQueryClient();

const bulletinsQuery = useQuery(adminQueries.bulletinsList());
const items = computed<BulletinRecord[]>(() => (bulletinsQuery.isError.value ? [] : (bulletinsQuery.data.value?.bulletins ?? [])));
const loading = computed(() => bulletinsQuery.isPending.value && !bulletinsQuery.data.value);
const error = ref('');
const { success, flashSuccess } = useFlashSuccess();
const saving = ref(false);
const editing = ref<Partial<BulletinRecord> | null>(null);

const emptyForm = () => ({
    title: '',
    content: '',
    imageUrl: '',
    linkUrl: '',
    linkText: '',
    position: 'home',
    level: 'info',
    enabled: true,
    sortOrder: 0,
    startsAt: '',
    endsAt: '',
});

const form = reactive(emptyForm());

watch(
    () => bulletinsQuery.error.value,
    (err) => {
        if (err) error.value = extractApiError(err, t('common.loadFailed'));
    },
    { immediate: true },
);

async function invalidateBulletins() {
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.bulletins.all });
    await queryClient.invalidateQueries({ queryKey: queryKeys.bulletins.all });
}

function reload() {
    void bulletinsQuery.refetch();
}

function openCreate() {
    editing.value = {};
    Object.assign(form, emptyForm());
    error.value = '';
}

function openEdit(row: BulletinRecord) {
    editing.value = row;
    Object.assign(form, {
        title: row.title,
        content: row.content,
        imageUrl: row.imageUrl,
        linkUrl: row.linkUrl,
        linkText: row.linkText,
        position: row.position,
        level: row.level,
        enabled: row.enabled,
        sortOrder: row.sortOrder,
        startsAt: isoToDateInput(row.startsAt),
        endsAt: isoToDateInput(row.endsAt),
    });
    error.value = '';
}

async function save() {
    if (saving.value) return;
    if (!form.title.trim()) {
        error.value = t('adminForm.bulletinTitleRequired');
        return;
    }
    saving.value = true;
    error.value = '';
    try {
        const body = {
            title: form.title,
            content: form.content,
            imageUrl: form.imageUrl,
            linkUrl: form.linkUrl,
            linkText: form.linkText,
            position: form.position,
            level: form.level,
            enabled: form.enabled,
            sortOrder: Number(form.sortOrder) || 0,
            // 开始取当天 00:00、结束取当天 23:59:59，保证结束日当天仍完整投放
            startsAt: dateInputToBoundary(form.startsAt, 'start')?.toISOString() ?? null,
            endsAt: dateInputToBoundary(form.endsAt, 'end')?.toISOString() ?? null,
        };
        if (editing.value?.id) {
            await $fetch(`/api/admin/bulletins/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body });
        } else {
            await $fetch('/api/admin/bulletins', { method: 'POST', body });
        }
        flashSuccess(t('common.saved'));
        editing.value = null;
        await invalidateBulletins();
        reload();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    } finally {
        saving.value = false;
    }
}

async function toggleEnabled(row: BulletinRecord) {
    try {
        await $fetch(`/api/admin/bulletins/${encodeURIComponent(row.id)}`, { method: 'PATCH', body: { enabled: !row.enabled } });
        await invalidateBulletins();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

async function remove(row: BulletinRecord) {
    if (!(await confirmDialog(t('adminForm.bulletinDeleteConfirm', { title: row.title })))) return;
    try {
        await $fetch(`/api/admin/bulletins/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
        flashSuccess(t('common.deleted'));
        await invalidateBulletins();
        reload();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

function positionLabel(value: string) {
    const item = BULLETIN_POSITIONS.find((entry) => entry.value === value);
    return item ? presetText(item, locale.value) : value;
}

function levelLabel(value: string) {
    const item = BULLETIN_LEVELS.find((entry) => entry.value === value);
    return item ? presetText(item, locale.value) : value;
}
</script>

<template>
    <div class="space-y-6">
        <div class="mb-0 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('nav.bulletins') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.bulletinSubtitle') }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <UButton color="primary" variant="solid" @click="openCreate">{{ t('admin.addRecord') }}</UButton>
            </div>
        </div>

        <UAlert color="error" variant="soft" v-if="error"
            ><template #description>
                {{ error }} <button type="button" class="ml-2 underline hover:no-underline" @click="reload">{{ t('common.retry') }}</button>
            </template></UAlert
        >
        <UAlert color="success" variant="soft" v-if="success"
            ><template #description>{{ success }}</template></UAlert
        >

        <AdminDrawer :open="editing !== null" :title="editing?.id ? t('common.edit') : t('admin.addRecord')" width-class="sm:max-w-2xl" @close="editing = null">
            <div class="grid gap-3 sm:grid-cols-2">
                <UInput
                    size="sm"
                    :aria-label="t('adminForm.bulletinTitlePlaceholder')"
                    v-model="form.title"
                    :placeholder="t('adminForm.bulletinTitlePlaceholder')"
                    class="w-full sm:col-span-2"
                />
                <UTextarea
                    size="sm"
                    :aria-label="t('adminForm.bulletinContentPlaceholder')"
                    v-model="form.content"
                    :rows="2"
                    :placeholder="t('adminForm.bulletinContentPlaceholder')"
                    class="w-full sm:col-span-2"
                />
                <!-- 配图：可从附件选择或直接上传，避免手填会过期的预签名地址 -->
                <div class="sm:col-span-2">
                    <ImagePicker v-model="form.imageUrl" :placeholder="t('adminForm.bulletinImagePlaceholder')" />
                </div>
                <UInput
                    size="sm"
                    :aria-label="t('adminForm.bulletinLinkPlaceholder')"
                    v-model="form.linkUrl"
                    :placeholder="t('adminForm.bulletinLinkPlaceholder')"
                />
                <UInput
                    size="sm"
                    :aria-label="t('adminForm.bulletinLinkTextPlaceholder')"
                    v-model="form.linkText"
                    :placeholder="t('adminForm.bulletinLinkTextPlaceholder')"
                />
                <select
                    v-model="form.position"
                    :aria-label="t('adminForm.selectPosition')"
                    class="app-border-line app-bg-surface app-text-strong w-full rounded-md border px-3 py-2 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                >
                    <option v-for="p in BULLETIN_POSITIONS" :key="p.value" :value="p.value">{{ presetText(p, locale) }}</option>
                </select>
                <select
                    v-model="form.level"
                    :aria-label="t('adminForm.selectLevel')"
                    class="app-border-line app-bg-surface app-text-strong w-full rounded-md border px-3 py-2 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                >
                    <option v-for="l in BULLETIN_LEVELS" :key="l.value" :value="l.value">{{ presetText(l, locale) }}</option>
                </select>
                <div class="flex items-center gap-2">
                    <span class="app-text-muted shrink-0 text-xs">{{ t('adminForm.bulletinSortLabel') }}</span>
                    <UInput size="sm" v-model.number="form.sortOrder" type="number" :aria-label="t('adminForm.bulletinSortLabel')" class="w-20" />
                </div>
                <label class="app-text-soft flex items-center gap-2 text-sm">
                    <input v-model="form.enabled" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                    <span>{{ t('common.enabled') }}</span>
                </label>
                <div class="flex items-center gap-2">
                    <span class="app-text-muted shrink-0 text-xs">{{ t('adminForm.bulletinStartLabel') }}</span>
                    <UInput size="sm" v-model="form.startsAt" type="date" :aria-label="t('adminForm.bulletinStartLabel')" class="w-auto" />
                </div>
                <div class="flex items-center gap-2">
                    <span class="app-text-muted shrink-0 text-xs">{{ t('adminForm.bulletinEndLabel') }}</span>
                    <UInput size="sm" v-model="form.endsAt" type="date" :aria-label="t('adminForm.bulletinEndLabel')" class="w-auto" />
                </div>
            </div>
            <template #footer>
                <UButton color="neutral" variant="ghost" @click="editing = null">{{ t('common.cancel') }}</UButton>
                <UButton color="primary" variant="solid" :disabled="saving" @click="save">{{ t('common.save') }}</UButton>
            </template>
        </AdminDrawer>

        <div v-if="loading" class="space-y-3">
            <USkeleton v-for="i in 3" :key="i" class="h-20 rounded-2xl" />
        </div>

        <div v-else-if="items.length" class="grid gap-3 sm:grid-cols-2">
            <UCard :ui="{ body: 'p-0' }" v-for="row in items" :key="row.id" class="p-5">
                <div class="flex items-start justify-between gap-3">
                    <div class="min-w-0">
                        <div class="flex flex-wrap items-center gap-2">
                            <h3 class="app-text-strong truncate text-sm font-bold">{{ row.title }}</h3>
                            <UBadge color="info" variant="soft" size="sm" class="rounded-full">{{ positionLabel(row.position) }}</UBadge>
                            <UBadge color="neutral" variant="soft" size="sm" class="rounded-full">{{ levelLabel(row.level) }}</UBadge>
                            <UBadge
                                color="neutral"
                                variant="soft"
                                size="sm"
                                :class="isBulletinActive(row) ? 'app-bg-success-soft app-text-success' : 'app-bg-surface-3 app-text-muted'"
                                class="rounded-full"
                            >
                                {{ isBulletinActive(row) ? t('storage.activeRunning') : t('storage.activePending') }}
                            </UBadge>
                        </div>
                        <p class="app-text-muted mt-1.5 line-clamp-2 text-xs">{{ row.content || '—' }}</p>
                        <p class="app-text-faint mt-1.5 text-xs tabular-nums">
                            {{ t('storage.sortOrder') }} {{ row.sortOrder }} · {{ bulletinWindowText(row.startsAt, row.endsAt) }}
                        </p>
                    </div>
                    <div class="flex shrink-0 flex-col items-end gap-2">
                        <button
                            role="switch"
                            type="button"
                            :class="row.enabled ? 'app-bg-brand' : 'app-bg-surface-3'"
                            class="relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-0 transition-colors"
                            :aria-checked="row.enabled"
                            :aria-label="t('adminForm.enable')"
                            :title="row.enabled ? t('common.enabled') : t('common.disabled')"
                            @click="toggleEnabled(row)"
                        />
                        <div class="flex items-center gap-1">
                            <UButton color="neutral" variant="ghost" size="sm" @click="openEdit(row)">{{ t('common.edit') }}</UButton>
                            <UButton color="error" variant="soft" size="sm" @click="remove(row)">{{ t('common.delete') }}</UButton>
                        </div>
                    </div>
                </div>
            </UCard>
        </div>

        <UCard :ui="{ body: 'p-0' }" v-else class="p-12">
            <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">📣</span>
                <p class="app-text-strong text-sm font-bold">{{ t('admin.tableEmpty') }}</p>
                <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('admin.addRecord') }}</p>
            </div>
        </UCard>
    </div>
</template>
