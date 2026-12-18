<script setup lang="ts">
import {
    badgeTone,
    extractApiError,
    formatRelativeTime,
    NOTIFICATION_TYPES,
    type NotificationRecord,
    type NotificationsResponse,
    presetLabelOf,
    presetText,
} from '@commons/contract';
import { useI18n } from 'vue-i18n';
import { useNavigate } from '@tanstack/vue-router';

/**
 * 个人中心「消息通知」分区的内容（原独立 /notifications 页面迁入）。
 * 未读数直接读写 shell-unread 共享状态，头部铃铛角标随已读操作实时更新。
 */
const { t, locale } = useI18n();
const navigate = useNavigate();

const items = ref<NotificationRecord[]>([]);
const total = ref(0);
const unread = useState('shell-unread', () => 0);
const page = ref(1);
const pageSize = 15;
const loading = ref(true); // 首帧即加载态：数据要等挂载后的请求，初值 false 会让「暂无…」空态先闪一帧
const error = ref('');
const { success, flashSuccess } = useFlashSuccess(2500);
const filter = ref<'all' | 'unread'>('all');
const type = ref('all');

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));

/** 筛选（全部/未读、类型）与翻页共用 load()，旧请求后回会把上一个筛选的结果写回来 */
let loadSeq = 0;

async function load() {
    const seq = ++loadSeq;
    loading.value = true;
    error.value = '';
    try {
        const res = await $fetch<NotificationsResponse>('/api/notifications', {
            query: {
                page: page.value,
                pageSize,
                unread: filter.value === 'unread' ? 1 : undefined,
                type: type.value === 'all' ? undefined : type.value,
            },
        });
        if (seq !== loadSeq) return;
        items.value = res.items;
        total.value = res.total;
        unread.value = res.unread;
    } catch (e) {
        if (seq !== loadSeq) return;
        // 失败时清空列表：保留上次结果会让「接口挂了」看起来像筛选后只剩这些
        items.value = [];
        total.value = 0;
        error.value = extractApiError(e, t('common.loadFailed'));
    } finally {
        if (seq === loadSeq) loading.value = false;
    }
}

onMounted(load);

watch([filter, type], () => {
    page.value = 1;
    void load();
});

function goPage(next: number) {
    if (next < 1 || next > totalPages.value) return;
    page.value = next;
    void load();
}

/**
 * 单条已读的在途护栏：`item.read` 要等响应回来才置真，所以开头那道 `if (item.read)` 在请求期间拦不住。
 * 卡片是 role="button" 的可聚焦元素并按 Enter/空格触发，而键盘按住不放会以系统重复率连发 keydown
 * （不是「连点两下」，是一次几十条），每条都打一次 POST。收件表有 (notification_id, user_id) 唯一索引，
 * 所以不会造出重复行，但会把同一批已读写入重复提交、并把 unread 反复回写给前端。
 */
const readInFlight = new Set<string>();

async function markRead(item: NotificationRecord) {
    if (item.read || readInFlight.has(item.id)) return;
    readInFlight.add(item.id);
    try {
        const res = await $fetch<{ unread: number }>('/api/notifications/read', { method: 'POST', body: { ids: [item.id] } });
        item.read = true;
        item.readAt = new Date().toISOString();
        unread.value = res.unread;
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    } finally {
        readInFlight.delete(item.id);
    }
}

/** 全部已读是 POST，请求期间按钮仍可点：连点会重复发同一批已读写入 */
const markingAll = ref(false);

async function markAllRead() {
    if (markingAll.value) return;
    markingAll.value = true;
    try {
        const res = await $fetch<{ updated: number; unread: number }>('/api/notifications/read', { method: 'POST', body: {} });
        items.value = items.value.map((item) => ({ ...item, read: true, readAt: item.readAt ?? new Date().toISOString() }));
        unread.value = res.unread;
        flashSuccess(t('notifications.allRead'));
        if (filter.value === 'unread') await load();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    } finally {
        markingAll.value = false;
    }
}

const typeLabel = (value: string) => presetLabelOf(NOTIFICATION_TYPES, value, locale.value);

/**
 * 「查看详情」：站内路径在 SPA 内跳转并补记已读；外链才新开窗口，
 * 与移动端通知页处理一致，避免把站内链接当成普通新标签页打开。
 */
function openLink(item: NotificationRecord) {
    const url = item.linkUrl;
    if (!url) return;
    void markRead(item);
    if (url.startsWith('/')) {
        void navigate({ href: url });
        return;
    }
    window.open(url, '_blank', 'noopener');
}
</script>

<template>
    <div class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
                <h2 class="flex items-center gap-2 text-base font-black">
                    <span>{{ t('notifications.title') }}</span>
                    <UBadge color="error" variant="soft" size="sm" v-if="unread" class="rounded-full">{{ unread }}</UBadge>
                </h2>
                <p class="app-text-faint mt-0.5 text-xs">{{ t('notifications.subtitle') }}</p>
            </div>
            <UButton color="neutral" variant="outline" type="button" :disabled="!unread || markingAll" @click="markAllRead">
                <AppIcon name="check-all" :size="16" />
                <span>{{ t('notifications.markAllRead') }}</span>
            </UButton>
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
        <UAlert color="success" variant="soft" v-if="success"
            ><template #description>{{ success }}</template></UAlert
        >

        <div class="flex flex-wrap items-center gap-2">
            <button
                type="button"
                class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold transition-colors"
                :class="filter === 'all' ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                :aria-pressed="filter === 'all'"
                @click="filter = 'all'"
            >
                {{ t('notifications.filterAll') }}
            </button>
            <button
                type="button"
                class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold transition-colors"
                :class="filter === 'unread' ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                :aria-pressed="filter === 'unread'"
                @click="filter = 'unread'"
            >
                {{ t('notifications.filterUnread') }}
            </button>
            <span class="app-bg-line mx-1 h-4 w-px" />
            <button
                type="button"
                class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold transition-colors"
                :class="type === 'all' ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                :aria-pressed="type === 'all'"
                @click="type = 'all'"
            >
                {{ t('common.all') }}
            </button>
            <button
                v-for="tp in NOTIFICATION_TYPES"
                :key="tp.value"
                type="button"
                class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold transition-colors"
                :class="type === tp.value ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                :aria-pressed="type === tp.value"
                @click="type = tp.value"
            >
                {{ presetText(tp, locale) }}
            </button>
        </div>

        <div v-if="loading" class="space-y-3">
            <USkeleton v-for="i in 5" :key="i" class="h-20" />
        </div>

        <div v-else-if="items.length" class="space-y-2">
            <UCard
                :ui="{ body: 'p-0' }"
                v-for="item in items"
                :key="item.id"
                class="relative p-4 transition-all transition-opacity hover:-translate-y-0.5 hover:shadow-md"
                :class="item.read ? 'opacity-70' : ''"
                role="button"
                tabindex="0"
                @click="markRead(item)"
                @keydown.enter.prevent="markRead(item)"
                @keydown.space.prevent="markRead(item)"
            >
                <div class="flex items-start gap-3">
                    <span class="app-bg-surface-3 mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full">
                        <AppIcon
                            :name="item.type === 'billing' ? 'credit-card-outline' : item.type === 'activity' ? 'gift-outline' : 'bell-outline'"
                            :size="16"
                        />
                    </span>
                    <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-center gap-2">
                            <p class="text-xs font-bold" :class="item.read ? '' : 'app-text-strong'">{{ item.title }}</p>
                            <span
                                :class="[
                                    'text-xxs app-text-xxs inline-flex items-center gap-1 rounded-full px-2 py-0.5 leading-normal font-bold',
                                    badgeTone(item.level),
                                ]"
                                >{{ typeLabel(item.type) }}</span
                            >
                            <UBadge color="error" variant="soft" size="sm" v-if="!item.read" class="app-text-xxs rounded-full">{{
                                t('notifications.unread')
                            }}</UBadge>
                        </div>
                        <p v-if="item.content" class="app-text-muted mt-1.5 text-xs leading-relaxed whitespace-pre-wrap">{{ item.content }}</p>
                        <div class="app-text-xxs mt-2 flex items-center gap-3">
                            <span class="app-text-faint">{{ formatRelativeTime(item.createdAt, locale) }}</span>
                            <a
                                v-if="item.linkUrl"
                                :href="item.linkUrl"
                                class="app-text-brand cursor-pointer font-semibold hover:underline"
                                :target="item.linkUrl.startsWith('/') ? undefined : '_blank'"
                                :rel="item.linkUrl.startsWith('/') ? undefined : 'noopener'"
                                @click.prevent.stop="openLink(item)"
                            >
                                {{ t('common.viewDetail') }}
                            </a>
                        </div>
                    </div>
                </div>
            </UCard>
        </div>

        <!-- 失败时不渲染空态：「暂无消息」会把接口故障读成「确实没有通知」 -->
        <div v-else-if="!error" class="app-border-line app-bg-surface flex flex-col items-center gap-2 rounded-2xl border p-12 text-center shadow-sm">
            <AppIcon name="bell-outline" :size="34" class="app-text-faint" />
            <p class="text-sm font-bold">{{ t('notifications.empty') }}</p>
            <p class="app-text-faint text-xs">{{ t('notifications.emptyHint') }}</p>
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
