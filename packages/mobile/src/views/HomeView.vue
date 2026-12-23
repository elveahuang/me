<script setup lang="ts">
import { matchesAgentCategory, type AgentSummary } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useFavorites } from '@commons/preferences';
import { useQuery } from '@tanstack/vue-query';
import { IonButtons, IonContent, IonHeader, IonRefresher, IonRefresherContent, IonSearchbar, IonTitle, IonToolbar, onIonViewWillEnter } from '@ionic/vue';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, fetchSession } from '../api/auth';
import BulletinBanner from '../components/BulletinBanner.vue';
import { loadErrorMessage } from '../composables/useSequencedLoad';
import { useTheme } from '../composables/useTheme';
import { useUnread } from '../composables/useUnread';
import PageShell from './PageShell.vue';

const { t } = useI18n();
const { toggleMode } = useTheme();
const { unread, refresh: refreshUnread } = useUnread();

const searchKeyword = ref('');
const { favorites, toggleFavorite: toggleFavoriteId } = useFavorites();
const userName = ref('');
const activeCategory = ref('all');

const agentsQuery = useQuery({
    queryKey: queryKeys.agents.list(),
    queryFn: async ({ signal }) => (await api<AgentSummary[]>('/api/agents', { signal })) ?? [],
    staleTime: 30_000,
});
const agents = computed<AgentSummary[]>(() => (agentsQuery.isError.value ? [] : (agentsQuery.data.value ?? [])));
// 首帧即加载态
const loading = computed(() => agentsQuery.isPending.value && !agentsQuery.data.value);
const error = computed(() => (agentsQuery.error.value ? loadErrorMessage(agentsQuery.error.value) : ''));

/** 下拉刷新与标签页回场刷新并发：Query 按 queryKey 合并正在进行的请求并按请求代次丢弃旧结果 */
async function loadAgents() {
    await agentsQuery.refetch();
}

async function handleRefresh(event: CustomEvent) {
    await loadAgents();
    (event.target as HTMLIonRefresherElement).complete();
}

onMounted(() => {
    // 收藏状态由共享 store 初始化并负责 localStorage 解析与旧键迁移
    void favorites.value;
});

// Ionic 标签页组件会随切换保活，onMounted 只在首次触发；
// 每次进入 Home 标签时刷新列表/角标/昵称，避免从聊天等页面返回后看到旧数据。
onIonViewWillEnter(() => {
    void loadAgents();
    void refreshUnread();
    void loadUserName();
});

async function loadUserName() {
    const session = await fetchSession();
    userName.value = session?.user?.name ?? '';
}

function toggleFavorite(id: string, event: Event) {
    event.preventDefault();
    event.stopPropagation();
    toggleFavoriteId(id);
}

const filteredAgents = computed(() => {
    const q = searchKeyword.value.trim().toLowerCase();
    let list = agents.value;

    // 分类筛选（匹配规则与 Web 端共用 @commons/contract 的 matchesAgentCategory）
    if (activeCategory.value === 'favorites') {
        list = list.filter((a) => favorites.value.includes(a.id));
    } else if (activeCategory.value !== 'all') {
        list = list.filter((a) => matchesAgentCategory(a, activeCategory.value));
    }

    if (q) {
        list = list.filter(
            (a) => a.name.toLowerCase().includes(q) || a.description?.toLowerCase().includes(q) || a.skills?.some((s) => s.name.toLowerCase().includes(q)),
        );
    }
    // 收藏置顶
    return [...list].sort((a, b) => {
        const aFav = favorites.value.includes(a.id) ? 1 : 0;
        const bFav = favorites.value.includes(b.id) ? 1 : 0;
        return bFav - aFav;
    });
});
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-title class="text-lg font-black">{{ userName ? t('agents.greeting', { name: userName }) : t('agents.title') }}</ion-title>
                <ion-buttons slot="end">
                    <router-link
                        to="/news"
                        class="app-text-soft app-hover-bg-surface-3 app-hover-text-strong mr-1 inline-flex items-center justify-center gap-1 rounded-xl border border-transparent px-2.5 py-2 text-xs leading-tight font-bold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                        :title="t('nav.news')"
                        :aria-label="t('nav.news')"
                        >📰</router-link
                    >
                    <router-link
                        to="/notifications"
                        class="app-text-soft app-hover-bg-surface-3 app-hover-text-strong relative mr-1 inline-flex items-center justify-center gap-1 rounded-xl border border-transparent px-2.5 py-2 text-xs leading-tight font-bold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                        :title="t('nav.notifications')"
                        :aria-label="t('nav.notifications')"
                    >
                        🔔
                        <ion-badge color="danger" v-if="unread" class="text-xxs absolute -top-0.5 right-0 h-4 min-w-4 justify-center px-1">
                            {{ unread > 99 ? '99+' : unread }}
                        </ion-badge>
                    </router-link>
                    <ion-button
                        color="medium"
                        fill="clear"
                        type="button"
                        class="mr-1 px-2.5"
                        :title="t('chat.toggleTheme')"
                        :aria-label="t('chat.toggleTheme')"
                        @click="toggleMode"
                    >
                        🌓
                    </ion-button>
                </ion-buttons>
            </ion-toolbar>
            <ion-toolbar class="px-2">
                <ion-searchbar
                    v-model="searchKeyword"
                    :placeholder="t('agents.searchPlaceholder')"
                    :aria-label="t('agents.searchPlaceholder')"
                    :debounce="200"
                    class="p-0 text-xs"
                />
            </ion-toolbar>
            <!-- 分类滑动胶囊栏 -->
            <div class="app-no-scrollbar flex items-center gap-1.5 overflow-x-auto px-4 pb-2 text-xs">
                <button
                    v-for="cat in [
                        { key: 'all', label: t('agents.categoryAll') },
                        { key: 'favorites', label: '★ ' + t('agents.categoryFavorites') },
                        { key: 'writing', label: '✍️ ' + t('agents.categoryWriting') },
                        { key: 'coding', label: '💻 ' + t('agents.categoryCoding') },
                        { key: 'productivity', label: '⚡ ' + t('agents.categoryProductivity') },
                    ]"
                    :key="cat.key"
                    type="button"
                    :class="[
                        'shrink-0 rounded-full px-3 py-1 font-bold transition-all active:scale-95',
                        activeCategory === cat.key ? 'app-bg-brand shadow-xs' : 'app-bg-surface-2 app-text-muted app-hover-bg-surface-3',
                    ]"
                    @click="activeCategory = cat.key"
                >
                    {{ cat.label }}
                </button>
            </div>
        </ion-header>

        <ion-content>
            <ion-refresher slot="fixed" @ion-refresh="handleRefresh">
                <ion-refresher-content :pulling-text="t('common.pullToRefresh')" refreshing-spinner="crescent" />
            </ion-refresher>

            <div class="p-4">
                <BulletinBanner position="home" />
                <p class="app-text-faint mb-3 text-xs">{{ t('agents.subtitle') }}</p>

                <div
                    v-if="error"
                    class="app-bg-danger-soft app-border-danger-soft app-text-danger mb-3 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
                >
                    <span>{{ error }}</span>
                    <ion-button
                        color="primary"
                        fill="clear"
                        type="button"
                        class="text-xxs shrink-0 px-3 py-1 [--background:var(--app-primary-color-soft)] [--color:var(--app-primary-color-text)]"
                        @click="loadAgents()"
                    >
                        {{ t('common.retry') }}
                    </ion-button>
                </div>

                <div class="grid grid-cols-2 gap-3">
                    <router-link
                        v-for="agent in filteredAgents"
                        :key="agent.id"
                        :to="`/chat/${agent.id}`"
                        class="app-border-line app-bg-surface relative flex flex-col justify-between rounded-2xl border p-4 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md active:scale-[0.97]"
                    >
                        <button
                            type="button"
                            class="absolute top-3 right-3 p-1 text-sm leading-none transition-transform active:scale-90"
                            :class="favorites.includes(agent.id) ? 'app-text-warning' : 'app-text-faint'"
                            :aria-label="t('common.favorite')"
                            :aria-pressed="favorites.includes(agent.id)"
                            @click="(e) => toggleFavorite(agent.id, e)"
                        >
                            ★
                        </button>

                        <div>
                            <div class="flex items-center gap-2 pr-5">
                                <span
                                    class="app-border-brand-soft app-bg-brand-soft inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border text-xl"
                                    >{{ agent.emoji || agent.avatar || '🤖' }}</span
                                >
                                <div class="min-w-0 flex-1">
                                    <span class="block truncate text-xs font-bold">{{ agent.name }}</span>
                                    <span v-if="favorites.includes(agent.id)" class="app-text-warning text-xxs font-extrabold">
                                        {{ t('agents.topPin') }}
                                    </span>
                                </div>
                            </div>
                            <p class="app-text-muted mt-2 line-clamp-2 text-xs leading-relaxed">{{ agent.description || t('common.none') }}</p>
                        </div>

                        <div v-if="agent.skills?.length" class="mt-3 flex flex-wrap gap-1">
                            <ion-chip v-for="s in agent.skills.slice(0, 2)" :key="s.id" class="text-xxs"> {{ s.name }} </ion-chip>
                            <span v-if="agent.skills.length > 2" class="app-text-faint text-xxs">+{{ agent.skills.length - 2 }}</span>
                        </div>
                    </router-link>
                </div>

                <!-- 骨架屏 -->
                <div v-if="loading && !agents.length" class="grid grid-cols-2 gap-3">
                    <div v-for="i in 4" :key="i" class="app-bg-surface-3 h-32 animate-pulse rounded-md" />
                </div>

                <!-- 失败时不渲染空态：否则「还没有智能体」会把「接口挂了」读成「真的没有数据」 -->
                <div v-if="!filteredAgents.length && !loading && !error" class="app-text-faint py-16 text-center text-xs">
                    <p class="mb-2 text-3xl">🔍</p>
                    <p class="app-text-strong font-bold">{{ t('agents.noAgents') }}</p>
                    <button
                        v-if="searchKeyword || activeCategory !== 'all'"
                        type="button"
                        class="app-bg-surface-3 app-text-brand mt-3 rounded-xl px-3 py-1.5 font-bold transition-transform active:scale-95"
                        @click="
                            searchKeyword = '';
                            activeCategory = 'all';
                        "
                    >
                        {{ t('agents.resetFilter') }}
                    </button>
                </div>
            </div>
        </ion-content>
    </PageShell>
</template>
