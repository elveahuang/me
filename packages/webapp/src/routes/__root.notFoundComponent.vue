<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Link } from '@tanstack/vue-router';

const { t } = useI18n();
</script>

<template>
    <UCard :ui="{ body: 'p-0' }" class="mx-auto mt-16 max-w-md p-8 text-center">
        <p class="text-5xl font-black">404</p>
        <p class="app-text-faint mt-3 text-sm">{{ t('common.notFound') }}</p>
        <Link
            to="/"
            class="app-bg-brand app-text-on-brand mt-6 inline-flex items-center justify-center gap-1 rounded-xl border border-transparent px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap shadow-sm transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-55"
            >{{ t('common.backHome') }}</Link
        >
    </UCard>
</template>
