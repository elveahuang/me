<script setup lang="ts">
import { formatDate, formatYuan, orderStatusLabelKey, orderStatusTone, type MeResponse, type OrdersResponse } from '@commons/contract';
import { useQuery } from '@tanstack/vue-query';
import { IonActionSheet, IonContent, IonHeader, IonRefresher, IonRefresherContent, IonTitle, IonToolbar, onIonViewWillEnter } from '@ionic/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { fetchSession, signOut, type SessionPayload } from '../api/auth';
import ThemeSettings from '../components/ThemeSettings.vue';
import ChangePasswordModal from '../components/ChangePasswordModal.vue';
import { loadErrorMessage, useSequencedLoad } from '../composables/useSequencedLoad';
import { useDialog } from '../composables/useDialog';
import { useUnread } from '../composables/useUnread';
import { setMobileLocale } from '../i18n';
import { meQueryOptions, ordersQueryOptions } from '../lib/queries';
import { version as appVersion } from '../../package.json';
import PageShell from './PageShell.vue';

const { t, locale } = useI18n();
const router = useRouter();
const { confirmDialog } = useDialog();

const session = ref<SessionPayload | null>(null);
const meQuery = useQuery(meQueryOptions());
const ordersQuery = useQuery(ordersQueryOptions());
const me = computed<MeResponse | null>(() => meQuery.data.value ?? null);
const orders = computed<OrdersResponse['orders']>(() => ordersQuery.data.value?.orders ?? []);
const showLanguageSheet = ref(false);
/** 修改密码弹层:走 Better Auth 内置 change-password,组件自含表单与成功态 */
const showChangePassword = ref(false);
const { loading, error, begin } = useSequencedLoad();

const membership = computed(() => me.value?.membership ?? null);
const stats = computed(() => me.value?.stats);
const recentOrders = computed(() => orders.value.slice(0, 3));
// 未读数来自共享 composable：在消息页标记已读后，返回本页角标自动同步
const { unread: unreadCount, refresh: refreshUnread, resetUnread } = useUnread();

/** 动作表文案随语言切换响应更新，不能在 setup 里一次性构造（同 AttachmentsView 的 categoryActions） */
const languageActions = computed(() => [
    { text: t('profile.zhCN'), handler: () => setMobileLocale('zh-CN') },
    { text: t('profile.enUS'), handler: () => setMobileLocale('en-US') },
    { text: t('common.cancel'), role: 'cancel' },
]);

async function loadData() {
    const guard = begin();
    try {
        const s = await fetchSession();
        await Promise.all([meQuery.refetch(), ordersQuery.refetch()]);
        if (guard.isStale()) return;
        session.value = s;
        // 未读角标为辅助信息，失败不影响个人中心其余内容
        void refreshUnread(true);
    } catch (e) {
        if (guard.isStale()) return;
        error.value = loadErrorMessage(e);
    } finally {
        guard.finish();
    }
}

async function handleRefresh(event: CustomEvent) {
    await loadData();
    (event.target as HTMLIonRefresherElement).complete();
}

// 标签页组件会随切换保活，onMounted 只在首次触发；每次进入本页时刷新资料、订单与未读角标，
// 避免在会员页购买后切回「我的」仍显示旧套餐。
onIonViewWillEnter(loadData);

async function logout() {
    if (!(await confirmDialog(t('profile.logoutConfirm')))) return;
    await signOut();
    // signOut() 已清空 Query 缓存；再复位未读缓存，确保重新挂载时不显示上一个账号角标
    await resetUnread();
    router.replace('/login');
}
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-title class="text-lg font-black">{{ t('nav.me') }}</ion-title>
            </ion-toolbar>
        </ion-header>

        <ion-content>
            <ion-refresher slot="fixed" @ion-refresh="handleRefresh">
                <ion-refresher-content :pulling-text="t('common.pullToRefresh')" refreshing-spinner="crescent" />
            </ion-refresher>

            <div v-if="session" class="space-y-4 p-4">
                <div
                    v-if="error"
                    class="app-bg-danger-soft app-border-danger-soft app-text-danger flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed"
                >
                    {{ error }}
                </div>

                <!-- 用户信息 -->
                <div class="app-border-line app-bg-surface flex items-center gap-4 rounded-2xl border p-5 shadow-sm">
                    <div class="app-text-on-brand app-bg-brand-gradient inline-flex h-14 w-14 items-center justify-center rounded-2xl text-xl font-bold">
                        {{ session.user.name?.[0]?.toUpperCase() || 'U' }}
                    </div>
                    <div class="min-w-0 flex-1">
                        <h2 class="truncate text-base font-black">{{ session.user.name }}</h2>
                        <p class="app-text-faint mt-1 truncate text-xs">{{ session.user.email }}</p>
                    </div>
                </div>

                <!-- 会员卡片 -->
                <div class="app-border-line app-bg-surface rounded-2xl border p-5 shadow-sm">
                    <div class="flex items-center justify-between">
                        <div>
                            <p class="app-text-faint text-xs">{{ t('profile.memberLevel') }}</p>
                            <h3 class="mt-0.5 text-base font-black">{{ membership?.plan?.name || t('billing.freePlan') }}</h3>
                        </div>
                        <router-link
                            to="/membership"
                            class="app-bg-brand-soft app-text-brand-text app-border-brand-soft inline-flex items-center justify-center gap-1 rounded-xl border px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                            >{{ t('billing.upgrade') }}</router-link
                        >
                    </div>

                    <div class="app-border-line mt-4 space-y-2 border-t pt-3 text-xs">
                        <div class="flex justify-between">
                            <span class="app-text-muted">{{ t('billing.usedToday') }}</span>
                            <span class="font-bold">
                                {{
                                    membership?.chatQuotaPerDay === null || membership?.chatQuotaPerDay === undefined
                                        ? t('billing.unlimited')
                                        : `${membership.usedToday} / ${membership.chatQuotaPerDay}`
                                }}
                            </span>
                        </div>
                        <div class="flex justify-between">
                            <span class="app-text-muted">{{ t('nav.conversations') }}</span>
                            <span class="font-bold">{{ stats?.totalConversations ?? 0 }}</span>
                        </div>
                        <div v-if="membership?.expiresAt" class="flex justify-between">
                            <span class="app-text-muted">{{ t('billing.expiresAt') }}</span>
                            <span class="font-bold">{{ formatDate(membership.expiresAt) }}</span>
                        </div>
                    </div>
                </div>

                <!-- 功能入口 -->
                <div class="app-border-line app-bg-surface app-divide-line divide-y rounded-2xl border p-0 shadow-sm">
                    <router-link to="/orders" class="app-active-bg-surface-3 flex items-center gap-3 p-3.5 transition-colors">
                        <span class="app-bg-surface-3 flex h-9 w-9 items-center justify-center rounded-xl text-base">🧾</span>
                        <span class="flex-1 text-xs font-bold">{{ t('nav.orders') }}</span>
                        <span class="app-text-faint text-xs">›</span>
                    </router-link>
                    <router-link to="/news" class="app-active-bg-surface-3 flex items-center gap-3 p-3.5 transition-colors">
                        <span class="app-bg-surface-3 flex h-9 w-9 items-center justify-center rounded-xl text-base">📰</span>
                        <span class="flex-1 text-xs font-bold">{{ t('nav.news') }}</span>
                        <span class="app-text-faint text-xs">›</span>
                    </router-link>
                    <router-link to="/notifications" class="app-active-bg-surface-3 flex items-center gap-3 p-3.5 transition-colors">
                        <span class="app-bg-surface-3 flex h-9 w-9 items-center justify-center rounded-xl text-base">🔔</span>
                        <span class="flex-1 text-xs font-bold">{{ t('nav.notifications') }}</span>
                        <ion-badge color="danger" v-if="unreadCount" class="text-xxs">{{ unreadCount > 99 ? '99+' : unreadCount }}</ion-badge>
                        <span class="app-text-faint text-xs">›</span>
                    </router-link>
                    <router-link to="/attachments" class="app-active-bg-surface-3 flex items-center gap-3 p-3.5 transition-colors">
                        <span class="app-bg-surface-3 flex h-9 w-9 items-center justify-center rounded-xl text-base">📎</span>
                        <span class="flex-1 text-xs font-bold">{{ t('nav.attachments') }}</span>
                        <span class="app-text-faint text-xs">›</span>
                    </router-link>
                    <button
                        type="button"
                        class="app-active-bg-surface-3 flex w-full items-center gap-3 p-3.5 text-left transition-colors"
                        @click="showChangePassword = true"
                    >
                        <span class="app-bg-surface-3 flex h-9 w-9 items-center justify-center rounded-xl text-base">🔑</span>
                        <span class="flex-1 text-xs font-bold">{{ t('profile.changePassword') }}</span>
                        <span class="app-text-faint text-xs">›</span>
                    </button>
                </div>

                <!-- 主题设置 -->
                <div>
                    <p class="app-text-faint mb-2 px-1 text-xs font-bold">{{ t('profile.preferences') }}</p>
                    <ThemeSettings />
                </div>

                <!-- 语言 -->
                <div class="app-border-line app-bg-surface-2 flex items-center justify-between rounded-xl border p-3.5">
                    <div>
                        <p class="text-xs font-bold">{{ t('profile.languageSelect') }}</p>
                        <p class="app-text-faint mt-0.5 text-xs">{{ locale === 'zh-CN' ? t('profile.zhCN') : t('profile.enUS') }}</p>
                    </div>
                    <ion-button color="medium" fill="outline" type="button" @click="showLanguageSheet = true">🌐 {{ t('common.change') }}</ion-button>
                </div>

                <!-- 最近订单（完整列表见 /orders 独立页） -->
                <div class="app-border-line app-bg-surface rounded-2xl border p-4 shadow-sm">
                    <div class="flex items-center justify-between gap-2">
                        <h3 class="text-sm font-black">{{ t('nav.orders') }}</h3>
                        <router-link to="/orders" class="app-text-brand text-xs font-semibold hover:underline">{{ t('billing.allOrders') }}</router-link>
                    </div>
                    <ul v-if="recentOrders.length" class="mt-3 space-y-3">
                        <li v-for="o in recentOrders" :key="o.id" class="flex items-center justify-between text-xs">
                            <div class="min-w-0">
                                <p class="truncate font-semibold">{{ o.planCode }}</p>
                                <p class="app-text-faint text-xxs mt-0.5 font-mono">{{ o.orderNo }}</p>
                            </div>
                            <div class="text-right">
                                <p class="font-black">¥{{ formatYuan(o.amountCents) }}</p>
                                <span
                                    :class="[
                                        'text-xxs mt-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 leading-normal font-bold',
                                        orderStatusTone(o.status),
                                    ]"
                                    >{{ t(orderStatusLabelKey(o.status)) }}</span
                                >
                            </div>
                        </li>
                    </ul>
                    <p v-else class="app-text-faint mt-3 text-center text-xs">{{ t('billing.ordersEmpty') }}</p>
                </div>

                <ion-button color="danger" fill="clear" class="py-3 [--background:var(--app-error-color-soft)]" @click="logout">{{
                    t('nav.logout')
                }}</ion-button>
                <!-- 版本号从 package.json 读取，避免与包版本双重维护漂移 -->
                <p class="app-text-faint text-xxs pb-4 text-center">ME Agent Platform · v{{ appVersion }}</p>
            </div>

            <div v-else class="flex h-full flex-col items-center justify-center p-8 text-center">
                <template v-if="loading">
                    <div class="app-bg-surface-3 h-14 w-14 animate-pulse rounded-2xl" />
                    <div class="app-bg-surface-3 mt-3 h-4 w-32 animate-pulse rounded-md" />
                    <p class="app-text-faint mt-4 text-xs">{{ t('common.loading') }}</p>
                </template>
                <!-- 会话拉取失败时空白骨架会被读成「还在加载」，这里显式报错并给重试入口 -->
                <template v-else>
                    <p class="text-3xl">⚠️</p>
                    <p class="app-text-faint mt-3 text-xs">{{ error || t('common.error') }}</p>
                    <ion-button color="medium" fill="outline" type="button" class="mt-4 px-4 py-1.5" @click="loadData">{{ t('common.retry') }}</ion-button>
                </template>
            </div>
        </ion-content>

        <ion-action-sheet
            :is-open="showLanguageSheet"
            :header="t('profile.languageSelect')"
            :buttons="languageActions"
            @did-dismiss="showLanguageSheet = false"
        />

        <ChangePasswordModal :open="showChangePassword" @close="showChangePassword = false" />
    </PageShell>
</template>
