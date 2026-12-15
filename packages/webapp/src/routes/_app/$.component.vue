<script setup lang="ts">
import { getRouteApi } from '@tanstack/vue-router';
import MarkdownContent from '~/components/MarkdownContent.vue';

const page = getRouteApi('/_app/$').useLoaderData();
</script>

<template>
    <div class="mx-auto max-w-3xl">
        <div v-if="page" class="app-card p-6">
            <MarkdownContent :value="page.body" />
        </div>
        <div v-else class="app-card p-8 text-center text-sm">页面不存在</div>
    </div>
</template>
