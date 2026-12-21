<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { useLocation, useNavigate } from '@tanstack/vue-router';

const { t } = useI18n();
const location = useLocation();
const navigate = useNavigate();

type TabKey = 'basic' | 'storage';
const tabs = computed<{ key: TabKey; label: string }[]>(() => [
    { key: 'basic', label: t('nav.basic') },
    { key: 'storage', label: t('nav.storage') },
]);

const searchParams = computed(() => location.value.search as Record<string, unknown>);

/** 当前分区由 ?tab= 决定，便于深链到指定分区；默认基础设置 */
const active = computed<TabKey>(() => (searchParams.value.tab === 'storage' ? 'storage' : 'basic'));

function setTab(key: TabKey) {
    void navigate({ to: location.value.pathname, search: { ...location.value.search, tab: key }, replace: true });
}
</script>

<template>
    <div class="space-y-6">
        <div>
            <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('settings.title') }}</h1>
            <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('settings.subtitle') }}</p>
        </div>

        <div class="app-border-line app-bg-surface-2 inline-flex items-center gap-0.5 rounded-lg border p-0.5">
            <button
                v-for="tab in tabs"
                :key="tab.key"
                type="button"
                class="text-xxs app-text-muted rounded-md px-2.5 py-1 font-bold transition-colors"
                :aria-pressed="active === tab.key"
                @click="setTab(tab.key)"
                :class="active === tab.key ? 'app-bg-brand-soft app-text-brand-text font-bold' : ''"
            >
                {{ tab.label }}
            </button>
        </div>

        <AdminSettingsBasic v-if="active === 'basic'" />
        <AdminSettingsStorage v-else />
    </div>
</template>
