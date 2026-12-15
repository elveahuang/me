<script setup lang="ts">
import { extractApiError, formatDate, type NewsDetailResponse } from '@commons/contract';
import { useI18n } from 'vue-i18n';
import { getRouteApi, useNavigate, useParams } from '@tanstack/vue-router';
import { $fetch } from '~/lib/http';
import { useHead } from '~/lib/head';

const { t } = useI18n();
const params = useParams({ from: '/_app/_auth/news/$id' });
const navigate = useNavigate();
const loaderData = getRouteApi('/_app/_auth/news/$id').useLoaderData();
const article = ref<NewsDetailResponse | null>(loaderData.value ?? null);
const loading = ref(!loaderData.value);
const error = ref('');
let loadSeq = 0;

async function load(id: string) {
    const seq = ++loadSeq;
    loading.value = true;
    error.value = '';
    try {
        const res = await $fetch<NewsDetailResponse>(`/api/news/${encodeURIComponent(id)}`);
        if (seq !== loadSeq) return;
        article.value = res;
    } catch (e) {
        if (seq !== loadSeq) return;
        article.value = null;
        error.value = extractApiError(e, t('common.loadFailed'));
    } finally {
        if (seq === loadSeq) loading.value = false;
    }
}

watch(
    () => params.value.id,
    (next, prev) => {
        if (!next || next === prev) return;
        void load(String(next));
    },
);

useHead(() => ({ title: article.value ? `${article.value.title} - ME` : 'ME' }));
</script>

<template>
    <div class="mx-auto max-w-3xl space-y-6">
        <button type="button" class="app-btn app-btn-ghost !px-2" @click="navigate({ href: '/news' })">
            <AppIcon name="arrow-left" :size="16" />
            <span>{{ t('news.backToList') }}</span>
        </button>

        <div v-if="loading" class="space-y-3">
            <div class="app-skeleton h-8 w-2/3" />
            <div class="app-skeleton h-52 w-full" />
            <div class="app-skeleton h-32 w-full" />
        </div>

        <div v-else-if="error" class="app-alert app-alert-danger flex flex-wrap items-center justify-between gap-3">
            <span>{{ error }}</span>
            <button type="button" class="app-btn app-btn-outline shrink-0 !py-1.5 !text-xs" @click="load(String(params.id))">
                {{ t('common.retry') }}
            </button>
        </div>

        <article v-else-if="article" class="space-y-5">
            <header class="space-y-3">
                <div class="flex flex-wrap items-center gap-2">
                    <span v-if="article.pinned" class="app-chip app-chip-brand !text-[10px]">
                        <AppIcon name="pin-outline" :size="11" />
                        <span>{{ t('agents.topPin') }}</span>
                    </span>
                    <span class="app-chip !text-[10px]">{{ article.category }}</span>
                    <span v-for="tag in article.tags" :key="tag" class="app-chip !text-[10px]">{{ tag }}</span>
                </div>
                <h1 class="text-2xl font-black tracking-tight sm:text-3xl">{{ article.title }}</h1>
                <div class="text-faint flex items-center gap-4 text-xs">
                    <span>{{ t('news.publishedAt') }}{{ t('common.colon') }}{{ formatDate(article.publishedAt || article.createdAt) }}</span>
                    <span class="inline-flex items-center gap-1">
                        <AppIcon name="eye-outline" :size="13" />
                        <span>{{ article.viewCount }} {{ t('news.views') }}</span>
                    </span>
                </div>
            </header>

            <img v-if="article.coverImage" :src="article.coverImage" :alt="article.title" class="max-h-96 w-full rounded-2xl object-cover" />

            <div v-if="article.summary" class="app-panel text-muted-2 p-4 text-xs leading-relaxed">{{ article.summary }}</div>

            <MarkdownContent :value="article.content" />

            <section v-if="article.related?.length" class="app-divider space-y-3 pt-5">
                <h2 class="text-sm font-black">{{ t('news.relatedTitle') }}</h2>
                <div class="grid gap-3 sm:grid-cols-2">
                    <NuxtLink v-for="item in article.related" :key="item.id" :to="`/news/${item.id}`" class="app-card app-card-hover p-3">
                        <p class="line-clamp-2 text-xs font-bold">{{ item.title }}</p>
                        <p class="text-faint mt-1.5 text-[10px]">{{ formatDate(item.publishedAt || item.createdAt) }}</p>
                    </NuxtLink>
                </div>
            </section>
        </article>
    </div>
</template>
