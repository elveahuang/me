<script setup lang="ts">
import { BRAND_PRESETS, extractApiError, presetText } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { adminQueries, type AdminBasicSettings as BasicSettings } from '~/lib/admin-queries';

const { t, locale } = useI18n();
const queryClient = useQueryClient();

const settingsQuery = useQuery(adminQueries.systemSettings());
const loading = computed(() => settingsQuery.isPending.value && !settingsQuery.data.value);
const saving = ref(false);
const error = ref('');
const { success, flashSuccess } = useFlashSuccess();
/** 是否成功拉到过真实配置：未拉到时不允许渲染可编辑表单，否则保存会把全局配置写回默认值 */
const loaded = computed(() => Boolean(settingsQuery.data.value));

const locales = [
    { key: 'zh-CN', label: '简体中文' },
    { key: 'en-US', label: 'English' },
];
const modes = [
    { key: 'light', label: 'adminForm.basicModeLight' },
    { key: 'dark', label: 'adminForm.basicModeDark' },
    { key: 'system', label: 'adminForm.basicModeSystem' },
];
const brands = computed(() =>
    BRAND_PRESETS.map((preset) => ({
        key: preset.value,
        swatch: preset.swatch,
        label: presetText(preset, locale.value),
    })),
);

const form = reactive<BasicSettings>({
    siteTitle: 'ME',
    defaultLocale: 'zh-CN',
    themeMode: 'system',
    themeBrand: 'purple',
});

async function load() {
    error.value = '';
    const res = await settingsQuery.refetch();
    if (res.error) error.value = extractApiError(res.error, t('common.loadFailed'));
}

watch(
    () => settingsQuery.data.value,
    (data) => {
        if (data) Object.assign(form, data);
    },
    { immediate: true },
);

watch(
    () => settingsQuery.error.value,
    (err) => {
        if (err) error.value = extractApiError(err, t('common.loadFailed'));
    },
    { immediate: true },
);

async function save() {
    if (saving.value) return;
    error.value = '';
    success.value = '';
    const title = form.siteTitle.trim();
    if (!title) {
        error.value = t('common.required', { field: t('adminForm.basicSiteTitle') });
        return;
    }
    saving.value = true;
    try {
        const next = await $fetch<BasicSettings>('/api/admin/system-settings', {
            method: 'PATCH',
            body: {
                siteTitle: title,
                defaultLocale: form.defaultLocale,
                themeMode: form.themeMode,
                themeBrand: form.themeBrand,
            },
        });
        Object.assign(form, next);
        queryClient.setQueryData(queryKeys.admin.systemSettings(), next);
        void queryClient.invalidateQueries({ queryKey: queryKeys.admin.stats() });
        flashSuccess(t('common.saved'));
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    } finally {
        saving.value = false;
    }
}
</script>

<template>
    <div class="space-y-4">
        <p class="app-text-faint text-xs">{{ t('settings.basicHint') }}</p>

        <UAlert color="error" variant="soft" v-if="error"
            ><template #description
                >{{ error }} <button type="button" class="ml-2 underline hover:no-underline" @click="load">{{ t('common.retry') }}</button></template
            ></UAlert
        >
        <UAlert color="success" variant="soft" v-if="success"
            ><template #description>{{ success }}</template></UAlert
        >

        <USkeleton v-if="loading" class="h-64 rounded-2xl" />
        <UCard :ui="{ body: 'p-0' }" v-else-if="loaded" class="space-y-6 p-6">
            <div class="space-y-1.5">
                <label for="settings-site-title" class="app-text-strong text-sm font-bold">{{ t('adminForm.basicSiteTitle') }}</label>
                <UInput
                    size="sm"
                    id="settings-site-title"
                    v-model="form.siteTitle"
                    maxlength="60"
                    :placeholder="t('adminForm.basicSiteTitlePlaceholder')"
                    class="w-full max-w-md"
                />
                <p class="app-text-faint text-xs">{{ t('adminForm.basicSiteTitleHint') }}</p>
            </div>

            <div class="space-y-1.5">
                <label for="settings-default-locale" class="app-text-strong text-sm font-bold">{{ t('adminForm.basicDefaultLocale') }}</label>
                <select
                    id="settings-default-locale"
                    v-model="form.defaultLocale"
                    class="app-border-line app-bg-surface app-text-strong w-full max-w-md rounded-md border px-3 py-2 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                >
                    <option v-for="option in locales" :key="option.key" :value="option.key">{{ option.label }}</option>
                </select>
                <p class="app-text-faint text-xs">{{ t('adminForm.basicDefaultLocaleHint') }}</p>
            </div>

            <div class="space-y-1.5">
                <p id="settings-theme-mode-label" class="app-text-strong text-sm font-bold">{{ t('adminForm.basicThemeMode') }}</p>
                <div
                    role="group"
                    aria-labelledby="settings-theme-mode-label"
                    class="app-border-line app-bg-surface-2 inline-flex items-center gap-0.5 rounded-lg border p-0.5"
                >
                    <button
                        v-for="item in modes"
                        :key="item.key"
                        type="button"
                        class="text-xxs app-text-muted rounded-md px-2.5 py-1 font-bold transition-colors"
                        :aria-pressed="form.themeMode === item.key"
                        @click="form.themeMode = item.key"
                        :class="form.themeMode === item.key ? 'app-bg-brand-soft app-text-brand-text font-bold' : ''"
                    >
                        <span>{{ t(item.label) }}</span>
                    </button>
                </div>
            </div>

            <div class="space-y-1.5">
                <p id="settings-theme-brand-label" class="app-text-strong text-sm font-bold">{{ t('adminForm.basicThemeBrand') }}</p>
                <div role="group" aria-labelledby="settings-theme-brand-label" class="flex flex-wrap gap-2.5">
                    <button
                        v-for="swatch in brands"
                        :key="swatch.key"
                        type="button"
                        class="h-8 w-8 rounded-full transition"
                        :class="form.themeBrand === swatch.key ? 'app-ring-brand' : 'hover:opacity-75'"
                        :style="{ backgroundColor: swatch.swatch }"
                        :aria-label="t('adminForm.brandColorOption', { color: swatch.label })"
                        :aria-pressed="form.themeBrand === swatch.key"
                        @click="form.themeBrand = swatch.key"
                    />
                </div>
                <p class="app-text-faint text-xs">{{ t('adminForm.basicThemeHint') }}</p>
            </div>

            <div class="app-border-line flex justify-end border-t pt-4">
                <UButton color="primary" variant="solid" type="button" :disabled="saving" @click="save">
                    {{ saving ? t('common.loading') : t('common.save') }}
                </UButton>
            </div>
        </UCard>
    </div>
</template>
