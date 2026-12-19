<script setup lang="ts">
import { extractApiError, formatDate, type NewsDetailResponse } from '@commons/contract';
import { useI18n } from 'vue-i18n';
import { Link, useNavigate, useParams } from '@tanstack/vue-router';
import { $fetch } from '~/lib/http';
import { Route } from './$id';

const { t } = useI18n();
const params = useParams({ from: '/_app/_auth/news/$id' });
const navigate = useNavigate();
const loaderData = Route.useLoaderData();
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

/**
 * loader 没给出数据时的兜底：未登录、文章不存在与接口失败都会让它返回 null，组件初始停在骨架屏，
 * 而上面只有路由参数变化才会触发 load()——直接打开或刷新详情页时没有任何东西去拉数据。
 * 已经有 loader 数据或有错误提示时不再请求。
 */
onMounted(() => {
    if (loaderData.value || error.value || !params.value.id) return;
    void load(String(params.value.id));
});
</script>

<template>
    <div class="mx-auto max-w-3xl space-y-6">
        <UButton color="neutral" variant="ghost" type="button" class="px-2" @click="navigate({ href: '/news' })">
            <AppIcon name="arrow-left" :size="16" />
            <span>{{ t('news.backToList') }}</span>
        </UButton>

        <div v-if="loading" class="space-y-3">
            <USkeleton class="h-8 w-2/3" />
            <USkeleton class="h-52 w-full" />
            <USkeleton class="h-32 w-full" />
        </div>

        <div
            v-else-if="error"
            class="app-bg-danger-soft app-border-danger-soft app-text-danger flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm leading-relaxed"
        >
            <span>{{ error }}</span>
            <UButton color="neutral" variant="outline" type="button" class="shrink-0 py-1.5 text-xs" @click="load(String(params.id))">
                {{ t('common.retry') }}
            </UButton>
        </div>

        <article v-else-if="article" class="space-y-5">
            <header class="space-y-3">
                <div class="flex flex-wrap items-center gap-2">
                    <UBadge color="primary" variant="soft" size="xs" v-if="article.pinned" class="app-text-xxs rounded-full">
                        <AppIcon name="pin-outline" :size="11" />
                        <span>{{ t('agents.topPin') }}</span>
                    </UBadge>
                    <UBadge color="neutral" variant="soft" size="xs" class="app-text-xxs rounded-full">{{ article.category }}</UBadge>
                    <UBadge color="neutral" variant="soft" size="xs" v-for="tag in article.tags" :key="tag" class="app-text-xxs rounded-full">{{ tag }}</UBadge>
                </div>
                <h1 class="text-2xl font-black tracking-tight sm:text-3xl">{{ article.title }}</h1>
                <div class="app-text-faint flex items-center gap-4 text-xs">
                    <span>{{ t('news.publishedAt') }}{{ t('common.colon') }}{{ formatDate(article.publishedAt || article.createdAt) }}</span>
                    <span class="inline-flex items-center gap-1">
                        <AppIcon name="eye-outline" :size="13" />
                        <span>{{ article.viewCount }} {{ t('news.views') }}</span>
                    </span>
                </div>
            </header>

            <img
                v-if="article.coverImage"
                :src="article.coverImage"
                :alt="article.title"
                loading="lazy"
                decoding="async"
                class="max-h-96 w-full rounded-2xl object-cover"
            />

            <div v-if="article.summary" class="app-border-line app-bg-surface-2 app-text-muted rounded-xl border p-4 text-xs leading-relaxed">
                {{ article.summary }}
            </div>

            <MarkdownContent :value="article.content" />

            <section v-if="article.related?.length" class="app-border-line space-y-3 border-t pt-5">
                <h2 class="text-sm font-black">{{ t('news.relatedTitle') }}</h2>
                <div class="grid gap-3 sm:grid-cols-2">
                    <Link
                        v-for="item in article.related"
                        :key="item.id"
                        :to="`/news/${encodeURIComponent(item.id)}`"
                        class="app-border-line app-bg-surface rounded-2xl border p-3 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
                    >
                        <p class="line-clamp-2 text-xs font-bold">{{ item.title }}</p>
                        <p class="app-text-faint app-text-xxs mt-1.5">{{ formatDate(item.publishedAt || item.createdAt) }}</p>
                    </Link>
                </div>
            </section>
        </article>
    </div>
</template>
