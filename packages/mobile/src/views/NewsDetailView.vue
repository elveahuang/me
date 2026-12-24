<script setup lang="ts">
import { formatDate, formatRelativeTime, type NewsDetailResponse } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery } from '@tanstack/vue-query';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonRefresher, IonRefresherContent, IonTitle, IonToolbar } from '@ionic/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute } from 'vue-router';
import { api } from '../api/auth';
import MobileMarkdownContent from '../components/MobileMarkdownContent.vue';
import { loadErrorMessage } from '../composables/useSequencedLoad';
import { renderableMediaUrl } from '../utils/media-url';
import PageShell from './PageShell.vue';

const { t, locale } = useI18n();
const route = useRoute();

const routeId = computed(() => String(route.params.id ?? ''));

const articleQuery = useQuery(() => ({
    queryKey: queryKeys.news.detail(routeId.value),
    queryFn: ({ signal }) =>
        // id 来自路由参数：vue-router 会把 %2F 解码成真正的 `/`，不编进单段的话
        // 一个深链就能让应用带着登录凭证去请求用户没选过的路径
        api<NewsDetailResponse>(`/api/news/${encodeURIComponent(routeId.value)}`, { signal }),
    enabled: computed(() => Boolean(routeId.value)),
    staleTime: 30_000,
}));

const article = computed<NewsDetailResponse | null>(() => articleQuery.data.value ?? null);
const loading = computed(() => articleQuery.isPending.value && !articleQuery.data.value);
const error = computed(() => (articleQuery.error.value ? loadErrorMessage(articleQuery.error.value) : ''));

async function load(id: string) {
    if (!id) return;
    await articleQuery.refetch();
}

/** 下拉刷新：重新拉取正文与相关推荐 */
async function handleRefresh(event: CustomEvent) {
    await load(routeId.value);
    (event.target as HTMLIonRefresherElement).complete();
}
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <!-- 原生返回语义：压栈式 router.push 会与侧滑/物理返回冲突（与 MembershipView 同规则） -->
                <ion-buttons slot="start">
                    <ion-back-button default-href="/news" text="" :aria-label="t('common.back')" />
                </ion-buttons>
                <ion-title class="text-sm font-black">{{ t('news.title') }}</ion-title>
            </ion-toolbar>
        </ion-header>

        <ion-content>
            <ion-refresher slot="fixed" @ion-refresh="handleRefresh">
                <ion-refresher-content :pulling-text="t('common.pullToRefresh')" refreshing-spinner="crescent" />
            </ion-refresher>

            <div class="space-y-4 p-4">
                <div v-if="loading" class="space-y-3">
                    <div class="app-bg-surface-3 h-7 w-3/4 animate-pulse rounded-md" />
                    <div class="app-bg-surface-3 h-44 w-full animate-pulse rounded-md" />
                    <div class="app-bg-surface-3 h-28 w-full animate-pulse rounded-md" />
                </div>

                <div
                    v-else-if="error"
                    class="app-bg-danger-soft app-border-danger-soft app-text-danger flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
                >
                    <span>{{ error }}</span>
                    <ion-button
                        color="primary"
                        fill="clear"
                        type="button"
                        class="text-xxs shrink-0 px-3 py-1 [--background:var(--app-primary-color-soft)] [--color:var(--app-primary-color-text)]"
                        @click="load(routeId)"
                    >
                        {{ t('common.retry') }}
                    </ion-button>
                </div>

                <article v-else-if="article" class="space-y-4">
                    <div class="space-y-2">
                        <div class="flex flex-wrap items-center gap-1.5">
                            <ion-chip
                                v-if="article.pinned"
                                class="text-xxs [--background:var(--app-primary-color-soft)] [--color:var(--app-primary-color-text)]"
                                >{{ t('agents.topPin') }}</ion-chip
                            >
                            <ion-chip class="text-xxs">{{ article.category }}</ion-chip>
                            <ion-chip v-for="tag in article.tags" :key="tag" class="text-xxs">{{ tag }}</ion-chip>
                        </div>
                        <h1 class="text-base leading-snug font-black">{{ article.title }}</h1>
                        <div class="app-text-faint text-xxs flex items-center gap-3">
                            <span>{{ formatDate(article.publishedAt || article.createdAt) }}</span>
                            <span>👁 {{ article.viewCount }}</span>
                        </div>
                    </div>

                    <!-- 相对地址在原生壳解析到 capacitor://localhost 必裂图：守卫返回空串时整块隐藏 -->
                    <img
                        v-if="renderableMediaUrl(article.coverImage)"
                        :src="renderableMediaUrl(article.coverImage)"
                        :alt="article.title"
                        class="max-h-72 w-full rounded-xl object-cover"
                    />

                    <p v-if="article.summary" class="app-text-muted app-bg-surface-3 rounded-xl p-3 text-xs leading-relaxed">
                        {{ article.summary }}
                    </p>

                    <!-- 正文：移动端沿用聊天的 Markdown 渲染能力（Comark） -->
                    <MobileMarkdownContent :value="article.content" />

                    <div v-if="article.related?.length" class="app-border-line space-y-2 border-t pt-4">
                        <h2 class="text-xs font-black">{{ t('news.relatedTitle') }}</h2>
                        <router-link
                            v-for="item in article.related"
                            :key="item.id"
                            :to="`/news/${item.id}`"
                            class="app-border-line app-bg-surface block rounded-2xl border p-3 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
                        >
                            <p class="line-clamp-2 text-xs font-bold">{{ item.title }}</p>
                            <p class="app-text-faint text-xxs mt-1">{{ formatRelativeTime(item.publishedAt || item.createdAt, locale) }}</p>
                        </router-link>
                    </div>
                </article>
            </div>
        </ion-content>
    </PageShell>
</template>
