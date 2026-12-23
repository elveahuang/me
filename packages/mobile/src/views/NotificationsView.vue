<script setup lang="ts">
import { formatRelativeTime, NOTIFICATION_TYPES, presetText, type NotificationRecord, type NotificationsResponse, type PresetItem } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import {
    IonActionSheet,
    IonBackButton,
    IonButtons,
    IonContent,
    IonHeader,
    IonRefresher,
    IonRefresherContent,
    IonTitle,
    IonToolbar,
    onIonViewWillEnter,
} from '@ionic/vue';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { api, extractApiError } from '../api/auth';
import AppPagination from '../components/AppPagination.vue';
import { useFlashSuccess } from '../composables/useFlashSuccess';
import { useIonContentScroll } from '../composables/useIonContentScroll';
import { loadErrorMessage } from '../composables/useSequencedLoad';
import { useUnread } from '../composables/useUnread';
import { openLinkSafely, safeLinkHref } from '../utils/nav-link';
import PageShell from './PageShell.vue';

const { t, locale } = useI18n();
const queryClient = useQueryClient();

const page = ref(1);
const pageSize = 15;
const filterUnread = ref(false);
const type = ref('all');
const actionError = ref('');
// 本页未读数：列表接口的返回值作为权威值，同时同步到共享状态供其他页面角标使用
const unread = ref(0);
const { setUnread } = useUnread();
const { success, flashSuccess } = useFlashSuccess();
const showTypeSheet = ref(false);
/** 切换筛选 / 翻页后让内容区回到顶部（见 useIonContentScroll） */
const { contentRef, scrollToTop } = useIonContentScroll();

const listQuery = useQuery({
    queryKey: computed(() =>
        queryKeys.notifications.list({
            page: page.value,
            pageSize,
            onlyUnread: filterUnread.value,
            type: type.value,
        }),
    ),
    queryFn: async ({ signal }) => {
        const query = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize) });
        if (filterUnread.value) query.set('unread', '1');
        if (type.value !== 'all') query.set('type', type.value);
        return api<NotificationsResponse>(`/api/notifications?${query.toString()}`, { signal });
    },
    staleTime: 30_000,
});

// 请求失败时清空列表：否则列表走空态，"接口挂了"会被读成"没有消息"；
// unread 角标是独立权威值，失败时保留不清零
const items = computed<NotificationRecord[]>(() => (listQuery.isError.value ? [] : (listQuery.data.value?.items ?? [])));
const total = computed(() => (listQuery.isError.value ? 0 : (listQuery.data.value?.total ?? 0)));
// 首帧即加载态
const loading = computed(() => listQuery.isPending.value && !listQuery.data.value);
const error = computed(() => actionError.value || (listQuery.error.value ? loadErrorMessage(listQuery.error.value) : ''));

watch(
    () => listQuery.data.value?.unread,
    (value) => {
        if (typeof value === 'number') {
            unread.value = value;
            setUnread(value);
        }
    },
    { immediate: true },
);

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
/** 是否处于筛选条件下：决定空态文案是「暂无消息」还是「没有匹配结果」 */
const isFiltering = computed(() => filterUnread.value || type.value !== 'all');
/** 契约的类型展示名带中英两份，按当前语言取（与附件页 categoryText 同规则） */
const typeText = (item: PresetItem) => presetText(item, locale.value);
const typeLabel = computed(() => {
    if (type.value === 'all') return t('common.all');
    const found = NOTIFICATION_TYPES.find((item) => item.value === type.value);
    return found ? typeText(found) : type.value;
});

/** 动作表文案要随语言切换响应更新，不能在 setup 里一次性构造 */
const typeActions = computed(() => [
    { text: t('common.all'), handler: () => (type.value = 'all') },
    ...NOTIFICATION_TYPES.map((item) => ({ text: typeText(item), handler: () => (type.value = item.value) })),
    { text: t('common.cancel'), role: 'cancel' },
]);

/** 等级左边线走主题语义色（裸 emerald/amber/red 调色板会绕过浅色/深色适配，违反主题令牌约定） */
const levelBorder: Record<string, string> = {
    info: '',
    success: 'border-l-2 border-l-success',
    warning: 'border-l-2 border-l-warning',
    danger: 'border-l-2 border-l-danger',
};

/** 未读/类型筛选与下拉刷新共用 refetch：先发后回的旧响应由 Query 按 queryKey 丢弃 */
async function load(reset = false) {
    if (reset) page.value = 1;
    await listQuery.refetch();
}

async function handleRefresh(event: CustomEvent) {
    await load(true);
    (event.target as HTMLIonRefresherElement).complete();
}

// Ionic 路由栈保活：从详情跳转返回时组件不重建，onMounted 不会再次触发。
// 首次进入本钩子同样触发（早于 mounted），加载只挂这里即可。
onIonViewWillEnter(() => load(true));

// 筛选条件变化即重新加载，并让内容区回到顶部（筛选按钮在页头，列表可能停在上一次的滚动位置）
watch([filterUnread, type], () => {
    scrollToTop();
    void load(true);
});

/** 翻页：越界点击（按钮已 disabled，这里是兜底）直接忽略 */
function changePage(next: number) {
    if (next < 1 || next > totalPages.value) return;
    page.value = next;
    scrollToTop();
    void load();
}

/** 清除筛选：恢复默认条件，加载由上面的 watch 触发（至少有一个条件会变化） */
function resetFilters() {
    filterUnread.value = false;
    type.value = 'all';
}

/**
 * 单条已读的在途护栏：`item.read` 要等响应回来才置真，开头那道 `if (item.read)` 在请求期间拦不住。
 * 卡片按 Enter/空格触发（与 Web ProfileNotifications 同规则），而键盘按住不放会以系统重复率连发
 * keydown——一次是几十条 POST，不是两条。收件表有唯一索引所以不会造出重复行，但同一批已读写入会重复提交。
 */
const readInFlight = new Set<string>();

async function markRead(item: NotificationRecord) {
    if (item.read || readInFlight.has(item.id)) return;
    readInFlight.add(item.id);
    try {
        const res = await api<{ unread: number }>('/api/notifications/read', { method: 'POST', body: JSON.stringify({ ids: [item.id] }) });
        unread.value = res.unread;
        setUnread(res.unread);
        void queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    } catch {
        // 标记已读失败不打断浏览
    } finally {
        readInFlight.delete(item.id);
    }
}

/** 全部已读在途护栏：请求期间连点会重复发同一批已读写入（与 Web ProfileNotifications 同规则） */
const markingAll = ref(false);

async function markAllRead() {
    if (!unread.value || markingAll.value) return;
    markingAll.value = true;
    try {
        const res = await api<{ unread: number }>('/api/notifications/read', { method: 'POST', body: JSON.stringify({}) });
        unread.value = res.unread;
        setUnread(res.unread);
        flashSuccess(t('notifications.allRead'));
        await queryClient.invalidateQueries({ queryKey: queryKeys.notifications.all });
    } catch (e) {
        actionError.value = extractApiError(e, t('common.error'));
    } finally {
        markingAll.value = false;
    }
}

const iconFor = (value: string) => NOTIFICATION_TYPES.find((item) => item.value === value)?.icon ?? '🔔';

const router = useRouter();

/**
 * 「查看」链接：站内相对地址走应用内路由，http(s) 外链交给系统浏览器，其它协议忽略——
 * 协议白名单与跳转动作收口在 openLinkSafely（原生壳下 target=_blank 的新窗口要么解析到
 * capacitor://localhost（404）要么跳出 App）。
 * 跳转的同时补上已读标记：卡片点击即已读是主交互，链接不该成为绕过它的入口。
 */
function openLink(item: NotificationRecord) {
    const url = item.linkUrl;
    if (!url) return;
    void markRead(item);
    openLinkSafely(router, url);
}
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-buttons slot="start">
                    <ion-back-button default-href="/tabs/me" text="" :aria-label="t('common.back')" />
                </ion-buttons>
                <ion-title class="text-lg font-black">
                    {{ t('notifications.title') }}
                    <span v-if="unread" class="app-text-danger ml-1 text-xs">({{ unread }})</span>
                </ion-title>
                <ion-button
                    slot="end"
                    color="medium"
                    fill="clear"
                    type="button"
                    class="mr-1 px-2 py-1 text-xs"
                    :disabled="!unread || markingAll"
                    @click="markAllRead"
                >
                    {{ t('notifications.markAllRead') }}
                </ion-button>
            </ion-toolbar>
            <div class="flex items-center gap-2 px-4 pb-2">
                <button
                    type="button"
                    class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold"
                    :class="filterUnread ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                    :aria-pressed="filterUnread"
                    @click="filterUnread = !filterUnread"
                >
                    {{ t('notifications.filterUnread') }}
                </button>
                <button
                    type="button"
                    class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold"
                    :class="type == 'all' ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                    @click="showTypeSheet = true"
                >
                    🏷 {{ typeLabel }}
                </button>
            </div>
        </ion-header>

        <ion-content ref="contentRef">
            <ion-refresher slot="fixed" @ion-refresh="handleRefresh">
                <ion-refresher-content :pulling-text="t('common.pullToRefresh')" refreshing-spinner="crescent" />
            </ion-refresher>

            <div class="space-y-2 p-4">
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
                <div
                    v-if="success"
                    class="app-bg-success-soft app-border-success-soft app-text-success flex gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
                >
                    {{ success }}
                </div>

                <div v-if="loading && !items.length" class="space-y-2">
                    <div v-for="i in 5" :key="i" class="app-bg-surface-3 h-20 animate-pulse rounded-md" />
                </div>

                <div v-else-if="items.length" class="space-y-2">
                    <div
                        v-for="item in items"
                        :key="item.id"
                        class="app-border-line app-bg-surface rounded-2xl border p-3 shadow-sm transition-opacity"
                        :class="[item.read ? 'opacity-65' : '', levelBorder[item.level] ?? '']"
                        role="button"
                        tabindex="0"
                        @click="markRead(item)"
                        @keydown.enter.prevent="markRead(item)"
                        @keydown.space.prevent="markRead(item)"
                    >
                        <div class="flex items-start gap-2.5">
                            <span class="app-bg-surface-3 mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm">
                                {{ iconFor(item.type) }}
                            </span>
                            <div class="min-w-0 flex-1">
                                <div class="flex items-start gap-1.5">
                                    <p class="flex-1 text-xs leading-snug font-bold">{{ item.title }}</p>
                                    <span v-if="!item.read" class="app-bg-danger mt-1 h-2 w-2 shrink-0 rounded-full" />
                                </div>
                                <p v-if="item.content" class="app-text-muted text-xxs mt-1 leading-relaxed whitespace-pre-wrap">{{ item.content }}</p>
                                <div class="mt-1.5 flex items-center gap-2">
                                    <span class="app-text-faint text-xxs">{{ formatRelativeTime(item.createdAt, locale) }}</span>
                                    <!-- href 只用于语义与长按菜单：站内路径给映射后的路由、外链给通过白名单的地址、
                                         其它协议不渲染 href；真正的跳转由 openLink 统一处理 -->
                                    <a
                                        v-if="item.linkUrl"
                                        :href="safeLinkHref(item.linkUrl)"
                                        class="app-text-brand text-xxs font-bold underline"
                                        @click.prevent.stop="openLink(item)"
                                    >
                                        {{ t('common.viewDetail') }}
                                    </a>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <!-- 空态分两种：没有任何消息，或筛选条件下没有命中；加载失败时（error）只留上面的错误条 -->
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
                        <p class="mb-2 text-3xl" aria-hidden="true">🔔</p>
                        <p class="font-bold">{{ t('notifications.empty') }}</p>
                        <p class="mt-1">{{ t('notifications.emptyHint') }}</p>
                    </template>
                </div>

                <AppPagination :page="page" :total-pages="totalPages" @prev="changePage(page - 1)" @next="changePage(page + 1)" />
            </div>
        </ion-content>

        <ion-action-sheet :is-open="showTypeSheet" :header="t('notifications.typeLabel')" :buttons="typeActions" @did-dismiss="showTypeSheet = false" />
    </PageShell>
</template>
