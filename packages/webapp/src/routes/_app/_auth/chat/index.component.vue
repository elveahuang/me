<script setup lang="ts">
import { extractApiError, formatDate, matchesAgentCategory, type AgentSummary, type ConversationSummary } from '@commons/contract';
import { useI18n } from 'vue-i18n';
import { Route } from './index';
import { Link } from '@tanstack/vue-router';
const { confirmDialog } = useConfirm();

const { t } = useI18n();
const loaderData = Route.useLoaderData();

const initialData = loaderData.value;
const agents = ref<AgentSummary[]>(initialData?.agents ?? []);
const conversations = ref<ConversationSummary[]>(initialData?.conversations ?? []);
const searchKeyword = ref('');
const activeCategory = ref('all');
const favorites = ref<string[]>([]);
const loading = ref(!initialData);
const loadError = ref(Boolean(initialData?.failed));

const categories = computed(() => [
    { key: 'all', label: t('agents.categoryAll') },
    { key: 'favorites', label: '★ ' + t('agents.categoryFavorites') },
    { key: 'writing', label: '✍️ ' + t('agents.categoryWriting') },
    { key: 'coding', label: '💻 ' + t('agents.categoryCoding') },
    { key: 'productivity', label: '⚡ ' + t('agents.categoryProductivity') },
]);

const hasActiveFilter = computed(() => Boolean(searchKeyword.value.trim() || activeCategory.value !== 'all'));

function resetFilters() {
    searchKeyword.value = '';
    activeCategory.value = 'all';
}

function loadFavorites() {
    try {
        const raw = JSON.parse(localStorage.getItem('favorite_agents') || '[]');
        favorites.value = Array.isArray(raw) ? raw.filter((f): f is string => typeof f === 'string') : [];
    } catch {
        favorites.value = [];
    }
}

async function load() {
    loading.value = true;
    loadError.value = false;
    loadFavorites();
    try {
        const [agentRes, convRes] = await Promise.all([$fetch<AgentSummary[]>('/api/agents'), $fetch<ConversationSummary[]>('/api/conversations')]);
        agents.value = agentRes;
        conversations.value = convRes;
    } catch {
        // 接口失败必须与「没有数据」区分，否则用户会把报错读成「暂无智能体」
        agents.value = [];
        conversations.value = [];
        loadError.value = true;
    } finally {
        loading.value = false;
    }
}

onMounted(() => {
    loadFavorites();
    if (!loaderData.value || loaderData.value.failed) {
        void load();
    }
});

function toggleFavorite(id: string, event: Event) {
    event.preventDefault();
    event.stopPropagation();
    if (favorites.value.includes(id)) {
        favorites.value = favorites.value.filter((f) => f !== id);
    } else {
        favorites.value.push(id);
    }
    try {
        localStorage.setItem('favorite_agents', JSON.stringify(favorites.value));
    } catch {
        // ignore
    }
}

const filteredAgents = computed(() => {
    const q = searchKeyword.value.trim().toLowerCase();
    let list = agents.value;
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
    // 收藏置顶排序
    return [...list].sort((a, b) => {
        const aFav = favorites.value.includes(a.id) ? 1 : 0;
        const bFav = favorites.value.includes(b.id) ? 1 : 0;
        return bFav - aFav;
    });
});

/** 删除会话失败的就地提示：面板常驻，靠 showTransient 的超时自动清除 */
const { error: listError, show: showListError } = useTransientError();

async function removeConversation(id: string) {
    if (!(await confirmDialog(t('chat.deleteConfirm')))) return;
    try {
        await $fetch(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
        conversations.value = conversations.value.filter((c) => c.id !== id);
    } catch (e) {
        showListError(extractApiError(e, t('common.error')));
    }
}
</script>

<template>
    <!-- 紧凑左右栏：会话历史固定 272px 侧栏，智能体广场作为主体居中铺开 -->
    <div class="grid grid-cols-1 gap-5 lg:grid-cols-[272px_minmax(0,1fr)] lg:gap-6">
        <!-- 最近会话历史列表 -->
        <aside class="order-2 min-w-0 lg:order-1">
            <div class="app-border-line app-bg-surface-2 flex flex-col overflow-hidden rounded-xl border lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)]">
                <h2 class="flex shrink-0 items-center justify-between px-4 py-3.5 text-sm font-black">
                    <span>{{ t('nav.conversations') }}</span>
                    <UBadge color="neutral" variant="soft" size="xs" class="rounded-full">{{ conversations.length }}</UBadge>
                </h2>

                <UAlert color="error" variant="soft" v-if="listError" class="" :ui="{ description: 'text-xs' }"
                    ><template #description>{{ listError }}</template></UAlert
                >

                <ul class="app-border-line max-h-[22rem] space-y-1.5 overflow-y-auto border-t px-2 pb-2 lg:max-h-none">
                    <li v-if="loading" class="space-y-1.5 py-1.5">
                        <USkeleton v-for="n in 4" :key="n" class="h-11 rounded-xl" />
                    </li>
                    <li v-for="c in conversations" :key="c.id" class="group app-hover-bg-surface-2 relative rounded-xl transition-colors">
                        <Link :to="`/chat/${c.agentId}?c=${c.id}`" class="block min-w-0 py-2.5 pr-8 pl-2.5 text-xs">
                            <p class="app-group-hover-brand truncate font-semibold transition-colors">{{ c.title }}</p>
                            <p class="app-text-faint app-text-xxs mt-1 flex items-center gap-1.5">
                                <span class="truncate">{{ c.agentName }}</span>
                                <span>·</span>
                                <span class="whitespace-nowrap">{{ formatDate(c.updatedAt) }}</span>
                            </p>
                        </Link>
                        <button
                            type="button"
                            class="app-hover-reveal app-text-faint app-hover-text-danger absolute top-1/2 right-1.5 block -translate-y-1/2 rounded-md p-2 transition-colors"
                            :title="t('chat.deleteChat')"
                            :aria-label="t('chat.deleteChat')"
                            @click="removeConversation(c.id)"
                        >
                            ✕
                        </button>
                    </li>
                    <li v-if="!conversations.length && !loading && !loadError">
                        <div class="flex flex-col items-center justify-center gap-1 px-2 py-9 text-center">
                            <div class="app-bg-surface-2 app-text-faint flex h-11 w-11 items-center justify-center rounded-xl text-lg">💬</div>
                            <p class="app-text-strong text-xs font-bold">{{ t('chat.sidebarEmptyTitle') }}</p>
                            <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('chat.sidebarEmptyDesc') }}</p>
                        </div>
                    </li>
                </ul>
            </div>
        </aside>

        <!-- 智能体广场列表 -->
        <section class="order-1 min-w-0 space-y-4 lg:order-2">
            <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                    <h1 class="flex items-center gap-2 text-xl font-black">
                        <span>{{ t('agents.title') }}</span>
                        <UBadge color="primary" variant="soft" size="xs" class="rounded-full">
                            {{ filteredAgents.length }}
                        </UBadge>
                    </h1>
                    <p class="app-text-muted mt-1 text-xs">{{ t('agents.subtitle') }}</p>
                </div>

                <!-- 搜索栏与标题同级，收窄后贴在操作行右侧 -->
                <div class="relative w-full shrink-0 sm:w-64">
                    <UInput
                        size="sm"
                        v-model="searchKeyword"
                        :placeholder="t('agents.searchPlaceholder')"
                        :aria-label="t('agents.searchPlaceholder')"
                        class="w-full"
                        :ui="{ base: 'pl-9 text-xs' }"
                    />
                    <span aria-hidden="true" class="app-text-faint absolute top-2.5 left-3 text-xs">🔍</span>
                    <button
                        v-if="searchKeyword"
                        type="button"
                        :aria-label="t('chat.clearInput')"
                        class="app-text-faint app-hover-text-strong absolute top-1.5 right-1.5 p-1.5 text-xs"
                        @click="searchKeyword = ''"
                    >
                        ✕
                    </button>
                </div>
            </div>

            <!-- 分类筛选与移动端广场保持一致，规则收敛在 @commons/contract 的 matchesAgentCategory -->
            <div class="flex flex-wrap items-center gap-1.5 text-xs">
                <button
                    v-for="cat in categories"
                    :key="cat.key"
                    type="button"
                    class="shrink-0 rounded-full px-3 py-1 font-bold transition-all active:scale-95"
                    :class="activeCategory === cat.key ? 'app-bg-brand shadow-xs' : 'app-bg-surface-2 app-text-muted app-hover-bg-surface-3'"
                    :aria-pressed="activeCategory === cat.key"
                    @click="activeCategory = cat.key"
                >
                    {{ cat.label }}
                </button>
            </div>

            <!-- 加载失败：与「没有数据」区分，给出重试入口 -->
            <UAlert
                color="error"
                variant="soft"
                v-if="loadError && !loading"
                class="app-border-line app-bg-surface p-6 shadow-sm"
                :ui="{ description: 'text-xs' }"
                ><template #description
                    ><div class="flex flex-wrap items-center justify-between gap-3">
                        <span>{{ t('common.error') }}</span>
                        <UButton color="neutral" variant="outline" type="button" class="shrink-0 py-1.5" @click="load">{{ t('common.retry') }}</UButton>
                    </div></template
                ></UAlert
            >

            <!-- 首屏骨架：避免加载期间只剩一片空白 -->
            <div v-else-if="loading && !filteredAgents.length" class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                <USkeleton v-for="n in 6" :key="n" class="h-28 rounded-xl" />
            </div>

            <!-- 智能体网格卡片：主体宽度足够，三列铺开 -->
            <div v-else class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                <Link
                    v-for="agent in filteredAgents"
                    :key="agent.id"
                    :to="`/chat/${agent.id}`"
                    class="app-border-line app-bg-surface group relative flex flex-col rounded-2xl border p-5 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
                >
                    <!-- 收藏：整块热区，已收藏时常亮高亮（不再另加文字标签） -->
                    <button
                        type="button"
                        class="absolute top-3.5 right-3.5 flex h-8 w-8 items-center justify-center rounded-full text-base transition-all active:scale-90"
                        :class="
                            favorites.includes(agent.id) ? 'app-bg-surface-3 app-text-warning' : 'app-text-faint app-hover-text-muted app-hover-bg-surface-3'
                        "
                        :aria-pressed="favorites.includes(agent.id)"
                        :title="favorites.includes(agent.id) ? t('common.cancel') : t('agents.topPin')"
                        @click="(e) => toggleFavorite(agent.id, e)"
                    >
                        ★
                    </button>

                    <div class="flex items-center gap-3 pr-8">
                        <div
                            class="app-border-brand-soft app-bg-brand-soft inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border text-2xl transition-transform group-hover:scale-105"
                        >
                            {{ agent.emoji || agent.avatar || '🤖' }}
                        </div>
                        <p class="app-group-hover-brand min-w-0 truncate text-sm font-bold transition-colors">{{ agent.name }}</p>
                    </div>

                    <p class="app-text-muted mt-3 line-clamp-2 min-h-10 flex-1 text-xs leading-relaxed">{{ agent.description || t('common.none') }}</p>

                    <!-- 技能标签收敛成一行并弱化，主行动点交给下方按钮 -->
                    <div v-if="agent.skills?.length" class="mt-3 flex gap-1.5 overflow-hidden">
                        <UBadge
                            color="neutral"
                            variant="soft"
                            size="xs"
                            v-for="s in agent.skills.slice(0, 2)"
                            :key="s.id"
                            class="app-text-xxs shrink-0 rounded-full px-2"
                        >
                            {{ s.name }}
                        </UBadge>
                        <UBadge color="neutral" variant="soft" size="xs" v-if="agent.skills.length > 2" class="app-text-xxs shrink-0 rounded-full px-2"
                            >+{{ agent.skills.length - 2 }}</UBadge
                        >
                    </div>

                    <span
                        class="text-xxs app-bg-brand-soft app-text-brand-text app-border-brand-soft mt-4 flex inline-flex w-full items-center justify-center gap-1 rounded-md border px-2 py-1 leading-tight font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                    >
                        {{ t('agents.startChat') }}
                        <span aria-hidden="true">→</span>
                    </span>
                </Link>

                <!-- 空态：区分「搜索无结果」与「平台暂无智能体」，各自给出下一步；加载失败时由上方错误横幅独占表达 -->
                <UCard :ui="{ body: 'p-0' }" v-if="!filteredAgents.length && !loading && !loadError" class="col-span-full">
                    <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                        <div class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">
                            {{ hasActiveFilter ? '🔍' : '🤖' }}
                        </div>
                        <p class="app-text-strong text-sm font-bold">{{ hasActiveFilter ? t('agents.noAgents') : t('agents.emptyPlaza') }}</p>
                        <p class="app-text-faint max-w-xs text-xs leading-normal">
                            {{ hasActiveFilter ? t('agents.tryOtherKeyword') : t('agents.emptyPlazaDesc') }}
                        </p>
                        <UButton color="neutral" variant="outline" size="sm" v-if="hasActiveFilter" type="button" class="mt-2" @click="resetFilters">
                            {{ t('agents.resetFilter') }}
                        </UButton>
                    </div>
                </UCard>
            </div>
        </section>
    </div>
</template>
