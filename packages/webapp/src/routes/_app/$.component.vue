<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Route } from './$';
import MarkdownContent from '~/components/MarkdownContent.vue';

const { t } = useI18n();
const page = Route.useLoaderData();
</script>

<template>
    <div class="mx-auto max-w-3xl">
        <UCard :ui="{ body: 'p-0' }" v-if="page" class="p-6">
            <MarkdownContent :value="page.body" />
        </UCard>
        <UCard :ui="{ body: 'p-0' }" v-else class="p-8 text-center text-sm">{{ t('common.notFound') }}</UCard>
    </div>
</template>
