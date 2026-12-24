<script setup lang="ts">
import { formatDate, type NewsListResponse, type NewsSummary } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery } from '@tanstack/vue-query';
import {
    IonBackButton,
    IonButtons,
    IonContent,
    IonHeader,
    IonRefresher,
    IonRefresherContent,
    IonSearchbar,
    IonTitle,
    IonToolbar,
    onIonViewWillEnter,
} from '@ionic/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../api/auth';
import BulletinBanner from '../components/BulletinBanner.vue';
import AppPagination from '../components/AppPagination.vue';
import { useIonContentScroll } from '../composables/useIonContentScroll';
import { loadErrorMessage } from '../composables/useSequencedLoad';
import { renderableMediaUrl } from '../utils/media-url';
import PageShell from './PageShell.vue';

const { t } = useI18n();

const page = ref(1);
const pageSize = 10;
const keyword = ref('');
const category = ref('all');
/** 切换筛选 / 翻页后让内容区回到顶部（见 useIonContentScroll） */
const { contentRef, scrollToTop } = useIonContentScroll();

const listQuery = useQuery(() => ({
    queryKey: queryKeys.news.list({
        page: page.value,
        pageSize,
        category: category.value === 'all' ? '' : category.value,
        keyword: keyword.value.trim(),
    }),
    queryFn: ({ signal }) => {
        const query = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize) });
        if (category.value !== 'all') query.set('category', category.value);
        if (keyword.value.trim()) query.set('keyword', keyword.value.trim());
        return api<NewsListResponse>(`/api/news?${query.toString()}`, { signal });
    },
    staleTime: 30_000,
}));

const items = computed<NewsSummary[]>(() => (listQuery.isError.value ? [] : (listQuery.data.value?.items ?? [])));
const total = computed(() => (listQuery.isError.value ? 0 : (listQuery.data.value?.total ?? 0)));
// 首帧即加载态
const loading = computed(() => listQuery.isPending.value && !listQuery.data.value);
const error = computed(() => (listQuery.error.value ? loadErrorMessage(listQuery.error.value) : ''));
const categories = computed(() => listQuery.data.value?.categories ?? []);

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
/** 是否处于筛选 / 搜索条件下：决定空态文案是「暂无资讯」还是「没有匹配结果」 */
const isFiltering = computed(() => keyword.value.trim() !== '' || category.value !== 'all');
const categoryChips = computed(() => [
    { value: 'all', label: t('common.all'), count: undefined as number | undefined },
    ...categories.value.map((item) => ({ value: item.value, label: item.value, count: item.count })),
]);

async function load(reset = false) {
    if (reset) page.value = 1;
    await listQuery.refetch();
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
    scrollToTop();
    void load(true);
}

function selectCategory(value: string) {
    if (category.value === value) return;
    category.value = value;
    scrollToTop();
    void load(true);
}

/** 翻页：越界点击（按钮已 disabled，这里是兜底）直接忽略 */
function changePage(next: number) {
    if (next < 1 || next > totalPages.value) return;
    page.value = next;
    scrollToTop();
    void load();
}

/** 清除筛选：恢复默认条件并回到顶部，避免停在上一次筛选的滚动位置 */
function resetFilters() {
    keyword.value = '';
    category.value = 'all';
    scrollToTop();
    void load(true);
}
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-buttons slot="start">
                    <ion-back-button default-href="/tabs/home" text="" :aria-label="t('common.back')" />
                </ion-buttons>
                <ion-title class="text-lg font-black">{{ t('news.title') }}</ion-title>
            </ion-toolbar>
            <ion-toolbar class="px-2">
                <ion-searchbar
                    v-model="keyword"
                    :placeholder="t('common.search')"
                    :aria-label="t('common.search')"
                    :debounce="300"
                    class="p-0 text-xs"
                    @ion-input="onSearch"
                />
            </ion-toolbar>
            <div v-if="categoryChips.length > 1" class="app-no-scrollbar flex items-center gap-1.5 overflow-x-auto px-4 pb-2 text-xs">
                <button
                    v-for="chip in categoryChips"
                    :key="chip.value"
                    type="button"
                    class="shrink-0 rounded-full border px-3 py-1 font-bold transition-colors"
                    :class="
                        category === chip.value
                            ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft border-transparent'
                            : 'app-bg-surface-2 app-text-muted app-border-line'
                    "
                    :aria-pressed="category === chip.value"
                    @click="selectCategory(chip.value)"
                >
                    {{ chip.label }}
                    <span v-if="chip.count !== undefined" class="ml-0.5 opacity-70">{{ chip.count }}</span>
                </button>
            </div>
        </ion-header>

        <ion-content ref="contentRef">
            <ion-refresher slot="fixed" @ion-refresh="handleRefresh">
                <ion-refresher-content :pulling-text="t('common.pullToRefresh')" refreshing-spinner="crescent" />
            </ion-refresher>

            <BulletinBanner position="global" />

            <div class="space-y-3 p-4">
                <div
                    v-if="error"
                    class="app-bg-danger-soft app-border-danger-soft app-text-danger flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
                >
                    <span>{{ error }}</span>
                    <ion-button
                        color="primary"
                        fill="clear"
                        type="button"
                        class="text-xxs shrink-0 px-3 py-1 [--background:var(--app-primary-color-soft)] [--color:var(--app-primary-color-text)]"
                        @click="load(true)"
                    >
                        {{ t('common.retry') }}
                    </ion-button>
                </div>

                <div v-if="loading && !items.length" class="space-y-3">
                    <div v-for="i in 4" :key="i" class="app-bg-surface-3 h-40 animate-pulse rounded-md" />
                </div>

                <div v-else-if="items.length" class="space-y-3">
                    <router-link
                        v-for="item in items"
                        :key="item.id"
                        :to="`/news/${item.id}`"
                        class="app-border-line app-bg-surface block overflow-hidden rounded-2xl border shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md active:scale-[0.98]"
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
                            <ion-chip
                                v-if="item.pinned"
                                class="text-xxs absolute top-2 left-2 [--background:var(--app-primary-color-soft)] [--color:var(--app-primary-color-text)]"
                                >{{ t('agents.topPin') }}</ion-chip
                            >
                        </div>
                        <div class="p-3">
                            <h3 class="line-clamp-2 text-xs font-black">{{ item.title }}</h3>
                            <p class="app-text-muted text-xxs mt-1 line-clamp-2 leading-relaxed">{{ item.summary || t('common.none') }}</p>
                            <div class="app-text-faint text-xxs mt-2 flex items-center justify-between">
                                <span>{{ formatDate(item.publishedAt || item.createdAt) }}</span>
                                <span>👁 {{ item.viewCount }}</span>
                            </div>
                        </div>
                    </router-link>
                </div>

                <!-- 空态分两种：没有任何资讯，或筛选 / 搜索条件下没有命中；加载失败时（error）只留上面的错误条 -->
                <div v-else-if="!error" class="app-text-faint py-16 text-center text-xs">
                    <template v-if="isFiltering">
                        <p class="mb-2 text-3xl" aria-hidden="true">🔍</p>
                        <p class="font-bold">{{ t('common.noMatch') }}</p>
                        <button
                            type="button"
                            class="app-bg-surface-3 app-text-brand mt-3 rounded-xl px-3 py-1.5 font-bold transition-transform active:scale-95"
                            @click="resetFilters"
                        >
                            {{ t('common.clearFilter') }}
                        </button>
                    </template>
                    <template v-else>
                        <p class="mb-2 text-3xl" aria-hidden="true">📰</p>
                        <p class="font-bold">{{ t('news.empty') }}</p>
                        <p class="mt-1">{{ t('news.emptyHint') }}</p>
                    </template>
                </div>

                <AppPagination :page="page" :total-pages="totalPages" @prev="changePage(page - 1)" @next="changePage(page + 1)" />
            </div>
        </ion-content>
    </PageShell>
</template>
