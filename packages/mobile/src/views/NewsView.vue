<script setup lang="ts">
import { formatDate, type NewsListResponse, type NewsSummary } from '@commons/contract';
import { IonContent, IonHeader, IonRefresher, IonRefresherContent, IonSearchbar, IonTitle, IonToolbar, onIonViewWillEnter } from '@ionic/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../api/auth';
import BulletinBanner from '../components/BulletinBanner.vue';
import AppPagination from '../components/AppPagination.vue';
import { loadErrorMessage, useSequencedLoad } from '../composables/useSequencedLoad';
import { renderableMediaUrl } from '../utils/media-url';
import PageShell from './PageShell.vue';

const { t } = useI18n();

const items = ref<NewsSummary[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 10;
// 首帧即加载态：数据要等 onMounted/onIonViewWillEnter 之后的请求，初值 false 会让「暂无…」空态先闪一帧
const { loading, error, begin } = useSequencedLoad();
const keyword = ref('');
const category = ref('all');

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));

/** 分类切换、搜索防抖与下拉刷新共用 load()：先发后回的旧响应会把上一个条件的列表写回来（守卫在 useSequencedLoad） */
async function load(reset = false) {
    const guard = begin();
    if (reset) page.value = 1;
    try {
        const query = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize) });
        if (category.value !== 'all') query.set('category', category.value);
        if (keyword.value.trim()) query.set('keyword', keyword.value.trim());
        const res = await api<NewsListResponse>(`/api/news?${query.toString()}`);
        if (guard.isStale()) return;
        items.value = res.items;
        total.value = res.total;
    } catch (e) {
        if (guard.isStale()) return;
        // 失败时清空列表：否则列表走空态，"接口挂了"会被读成"没有内容"；
        // 分页脚注按 total 渲染，留着上一次成功的 total 会与错误横幅并存且页码可点
        items.value = [];
        total.value = 0;
        error.value = loadErrorMessage(e);
    } finally {
        guard.finish();
    }
}

async function handleRefresh(event: CustomEvent) {
    await load(true);
    (event.target as HTMLIonRefresherElement).complete();
}

// Ionic 路由栈保活：从详情页返回时组件不重建，onMounted 不会再次触发。
// 首次进入本钩子同样触发（早于 mounted），加载只挂这里即可。
onIonViewWillEnter(() => load(true));

/** ion-searchbar 自带 :debounce="300"，无需再叠一层手写定时器 */
function onSearch() {
    void load(true);
}
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-title class="!text-lg font-black">{{ t('news.title') }}</ion-title>
            </ion-toolbar>
            <ion-toolbar class="px-2">
                <ion-searchbar v-model="keyword" :placeholder="t('common.search')" :debounce="300" class="p-0 text-xs" @ion-input="onSearch" />
            </ion-toolbar>
        </ion-header>

        <ion-content>
            <template v-slot:fixed>
                <ion-refresher @ion-refresh="handleRefresh">
                    <ion-refresher-content :pulling-text="t('common.pullToRefresh')" refreshing-spinner="crescent" />
                </ion-refresher>
            </template>

            <BulletinBanner position="global" />

            <div class="space-y-3 p-4">
                <div v-if="error" class="app-alert app-alert-danger flex items-center justify-between gap-2 !text-[11px]">
                    <span>{{ error }}</span>
                    <button type="button" class="app-btn app-btn-soft shrink-0 !px-3 !py-1 !text-[10px]" @click="load(true)">
                        {{ t('common.retry') }}
                    </button>
                </div>

                <div v-if="loading && !items.length" class="space-y-3">
                    <div v-for="i in 4" :key="i" class="app-skeleton h-40" />
                </div>

                <div v-else-if="items.length" class="space-y-3">
                    <router-link
                        v-for="item in items"
                        :key="item.id"
                        :to="`/news/${item.id}`"
                        class="app-card app-card-hover block overflow-hidden transition-transform active:scale-[0.98]"
                    >
                        <div class="app-bg-surface-3 relative h-36">
                            <!-- 相对地址在原生壳解析到 capacitor://localhost 必裂图：守卫返回空串时回退到占位图标 -->
                            <img
                                v-if="renderableMediaUrl(item.coverImage)"
                                :src="renderableMediaUrl(item.coverImage)"
                                :alt="item.title"
                                class="h-full w-full object-cover"
                            />
                            <div v-else class="app-text-faint flex h-full items-center justify-center text-3xl">📰</div>
                            <span v-if="item.pinned" class="app-chip app-chip-brand absolute top-2 left-2 !text-[9px]">{{ t('agents.topPin') }}</span>
                        </div>
                        <div class="p-3">
                            <h3 class="line-clamp-2 text-xs font-black">{{ item.title }}</h3>
                            <p class="app-text-muted mt-1 line-clamp-2 text-[10px] leading-relaxed">{{ item.summary || t('common.none') }}</p>
                            <div class="app-text-faint mt-2 flex items-center justify-between text-[9px]">
                                <span>{{ formatDate(item.publishedAt || item.createdAt) }}</span>
                                <span>👁 {{ item.viewCount }}</span>
                            </div>
                        </div>
                    </router-link>
                </div>

                <div v-else-if="!error" class="app-text-faint py-16 text-center text-xs">
                    <p class="mb-2 text-3xl">📰</p>
                    <p class="font-bold">{{ t('news.empty') }}</p>
                    <p class="mt-1">{{ t('news.emptyHint') }}</p>
                </div>

                <AppPagination
                    :page="page"
                    :total-pages="totalPages"
                    @prev="
                        page -= 1;
                        load();
                    "
                    @next="
                        page += 1;
                        load();
                    "
                />
            </div>
        </ion-content>
    </PageShell>
</template>
