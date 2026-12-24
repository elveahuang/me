<script setup lang="ts">
import { extractApiError, formatDate, type NewsListResponse, type NewsSummary } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { keepPreviousData, useQuery } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { Route } from './index';
import { Link } from '@tanstack/vue-router';

const { t } = useI18n();
const loaderData = Route.useLoaderData();

const initialData = loaderData.value;
const page = ref(1);
const pageSize = 9;
const keyword = ref('');
const category = ref('all');

const listQuery = useQuery(() => ({
    queryKey: queryKeys.news.list({
        page: page.value,
        pageSize,
        category: category.value === 'all' ? '' : category.value,
        keyword: keyword.value.trim(),
    }),
    queryFn: ({ signal }) =>
        $fetch<NewsListResponse>('/api/news', {
            query: {
                page: page.value,
                pageSize,
                category: category.value === 'all' ? undefined : category.value,
                keyword: keyword.value.trim() || undefined,
            },
            signal,
        }),
    initialData: page.value === 1 && category.value === 'all' && !keyword.value.trim() ? (initialData ?? undefined) : undefined,
    placeholderData: keepPreviousData,
}));

const items = computed<NewsSummary[]>(() => (listQuery.isError.value ? [] : (listQuery.data.value?.items ?? [])));
const categories = computed(() => listQuery.data.value?.categories ?? initialData?.categories ?? []);
const total = computed(() => (listQuery.isError.value ? 0 : (listQuery.data.value?.total ?? 0)));
const loading = computed(() => listQuery.isPending.value && !listQuery.data.value);
const error = computed(() => (listQuery.error.value ? extractApiError(listQuery.error.value, t('common.loadFailed')) : ''));

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));

function load() {
    void listQuery.refetch();
}

/** 搜索防抖；Query 按 queryKey 丢弃旧请求结果，卸载时清理定时器 */
let timer: ReturnType<typeof setTimeout> | null = null;
watch(keyword, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        page.value = 1;
        void load();
    }, 300);
});
onBeforeUnmount(() => {
    if (timer) clearTimeout(timer);
});

watch(category, () => {
    page.value = 1;
    void load();
});

function goPage(next: number) {
    if (next < 1 || next > totalPages.value) return;
    page.value = next;
    void load();
}
</script>

<template>
    <div class="space-y-6">
        <!-- 全站宣传栏由 default 布局统一渲染，这里不再重复放置，避免同一内容出现两次 -->
        <div>
            <h1 class="text-2xl font-black tracking-tight">{{ t('news.title') }}</h1>
            <p class="app-text-faint mt-1 text-xs">{{ t('news.subtitle') }}</p>
        </div>

        <UAlert color="error" variant="soft" v-if="error"
            ><template #description
                ><div class="flex flex-wrap items-center justify-between gap-3">
                    <span>{{ error }}</span>
                    <UButton color="primary" variant="soft" type="button" class="app-text-xxs shrink-0 px-3 py-1" @click="load">{{
                        t('common.retry')
                    }}</UButton>
                </div></template
            ></UAlert
        >

        <div class="flex flex-wrap items-center gap-2">
            <div class="relative flex-1 sm:max-w-xs">
                <AppIcon name="magnify" :size="15" class="app-text-faint pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" />
                <UInput
                    size="sm"
                    v-model="keyword"
                    class="w-full"
                    :placeholder="t('common.search')"
                    :aria-label="t('common.search')"
                    :ui="{ base: 'pl-8 text-xs' }"
                />
            </div>
            <button
                type="button"
                class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold transition-colors"
                :class="category === 'all' ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                :aria-pressed="category === 'all'"
                @click="category = 'all'"
            >
                {{ t('common.all') }}
            </button>
            <button
                v-for="c in categories"
                :key="c.value"
                type="button"
                class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold transition-colors"
                :class="category === c.value ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                :aria-pressed="category === c.value"
                @click="category = c.value"
            >
                {{ c.value }} ({{ c.count }})
            </button>
        </div>

        <div v-if="loading" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <USkeleton v-for="i in 6" :key="i" class="h-56" />
        </div>

        <div v-else-if="items.length" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Link
                v-for="item in items"
                :key="item.id"
                :to="`/news/${item.id}`"
                class="app-border-line app-bg-surface group flex flex-col overflow-hidden rounded-2xl border shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
            >
                <div class="app-bg-surface-3 relative h-40 overflow-hidden">
                    <img
                        v-if="item.coverImage"
                        :src="item.coverImage"
                        :alt="item.title"
                        class="h-full w-full object-cover transition-transform group-hover:scale-105"
                    />
                    <div v-else class="app-text-faint flex h-full items-center justify-center">
                        <AppIcon name="newspaper-variant-outline" :size="38" />
                    </div>
                    <UBadge color="primary" variant="soft" size="xs" v-if="item.pinned" class="app-text-xxs absolute top-2 left-2 rounded-full">
                        <AppIcon name="pin-outline" :size="11" />
                        <span>{{ t('agents.topPin') }}</span>
                    </UBadge>
                </div>
                <div class="flex flex-1 flex-col p-4">
                    <h2 class="app-group-hover-brand line-clamp-2 text-sm font-black transition-colors">{{ item.title }}</h2>
                    <p class="app-text-muted mt-2 line-clamp-3 flex-1 text-xs leading-relaxed">{{ item.summary || t('common.none') }}</p>
                    <div class="app-border-line app-text-xxs mt-3 flex items-center justify-between border-t pt-2">
                        <span class="app-text-faint">{{ formatDate(item.publishedAt || item.createdAt) }}</span>
                        <span class="app-text-faint inline-flex items-center gap-1">
                            <AppIcon name="eye-outline" :size="12" />
                            <span>{{ item.viewCount }}</span>
                        </span>
                    </div>
                </div>
            </Link>
        </div>

        <!-- 失败时不渲染空态：否则「暂无资讯」会把「接口挂了」读成「真的没有内容」 -->
        <div v-else-if="!error" class="app-border-line app-bg-surface flex flex-col items-center gap-2 rounded-2xl border p-12 text-center shadow-sm">
            <AppIcon name="newspaper-variant-outline" :size="34" class="app-text-faint" />
            <p class="text-sm font-bold">{{ t('news.empty') }}</p>
            <p class="app-text-faint text-xs">{{ t('news.emptyHint') }}</p>
        </div>

        <div v-if="totalPages > 1" class="flex items-center justify-center gap-2">
            <UButton
                color="neutral"
                variant="outline"
                type="button"
                class="px-3"
                :disabled="page <= 1"
                :aria-label="t('common.prevPage')"
                @click="goPage(page - 1)"
            >
                <AppIcon name="chevron-left" :size="16" />
            </UButton>
            <span class="text-xs">{{ page }} / {{ totalPages }}</span>
            <UButton
                color="neutral"
                variant="outline"
                type="button"
                class="px-3"
                :disabled="page >= totalPages"
                :aria-label="t('common.nextPage')"
                @click="goPage(page + 1)"
            >
                <AppIcon name="chevron-right" :size="16" />
            </UButton>
        </div>
    </div>
</template>
