<script setup lang="ts">
import { formatDate, formatYuan, orderStatusLabelKey, orderStatusTone, type OrdersResponse } from '@commons/contract';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonRefresher, IonRefresherContent, IonTitle, IonToolbar, onIonViewWillEnter } from '@ionic/vue';
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../api/auth';
import { loadErrorMessage, useSequencedLoad } from '../composables/useSequencedLoad';
import PageShell from './PageShell.vue';

const { t } = useI18n();

const orders = ref<OrdersResponse['orders']>([]);
// 首帧即加载态：数据要等进入钩子触发后的请求，初值 false 会让「暂无订单」空态先闪一帧
const { loading, error, begin } = useSequencedLoad();

/** 下拉刷新与页面进入共用 load()，旧响应后回会覆盖当前结果（守卫在 useSequencedLoad） */
async function load() {
    const guard = begin();
    try {
        const res = await api<OrdersResponse>('/api/billing/orders');
        if (guard.isStale()) return;
        orders.value = res.orders;
    } catch (e) {
        if (guard.isStale()) return;
        // 失败时清空列表，避免把「接口挂了」渲染成「暂无订单」
        orders.value = [];
        error.value = loadErrorMessage(e);
    } finally {
        guard.finish();
    }
}

async function handleRefresh(event: CustomEvent) {
    await load();
    (event.target as HTMLIonRefresherElement).complete();
}

// Ionic 路由栈保活：从其它页返回时组件不重建，只在进入钩子里刷新即可
onIonViewWillEnter(load);
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-buttons slot="start">
                    <ion-back-button default-href="/tabs/me" text="" :aria-label="t('common.back')" />
                </ion-buttons>
                <ion-title class="text-lg font-black">{{ t('nav.orders') }}</ion-title>
            </ion-toolbar>
        </ion-header>

        <ion-content>
            <ion-refresher slot="fixed" @ion-refresh="handleRefresh">
                <ion-refresher-content :pulling-text="t('common.pullToRefresh')" refreshing-spinner="crescent" />
            </ion-refresher>

            <div class="space-y-3 p-4">
                <p class="app-text-faint text-xs">{{ t('billing.ordersSubtitle') }}</p>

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
                        @click="load"
                    >
                        {{ t('common.retry') }}
                    </ion-button>
                </div>

                <div v-if="loading && !orders.length" class="space-y-2">
                    <div v-for="i in 4" :key="i" class="app-bg-surface-3 h-20 animate-pulse rounded-md" />
                </div>

                <div v-else-if="orders.length" class="space-y-2.5">
                    <div v-for="o in orders" :key="o.id" class="app-border-line app-bg-surface rounded-2xl border p-3.5 shadow-sm">
                        <div class="flex items-start justify-between gap-2">
                            <div class="min-w-0">
                                <p class="truncate text-xs font-bold">
                                    {{ o.planCode }} · {{ o.period === 'yearly' ? t('billing.yearly') : t('billing.monthly') }}
                                </p>
                                <p class="app-text-faint text-xxs mt-0.5 font-mono">{{ o.orderNo }}</p>
                            </div>
                            <span
                                :class="[
                                    'text-xxs mt-0.5 inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 leading-normal font-bold',
                                    orderStatusTone(o.status),
                                ]"
                                >{{ t(orderStatusLabelKey(o.status)) }}</span
                            >
                        </div>
                        <div class="mt-2.5 flex items-center justify-between text-xs">
                            <span class="app-text-faint">{{ o.provider === 'wechat' ? t('billing.wechatPay') : t('billing.mockPay') }}</span>
                            <span class="font-black">¥{{ formatYuan(o.amountCents) }}</span>
                        </div>
                        <p class="app-text-faint text-xxs mt-1.5">{{ formatDate(o.createdAt) }}</p>
                    </div>
                </div>

                <div v-else-if="!error" class="app-text-faint py-16 text-center text-xs">
                    <p class="mb-2 text-3xl">🧾</p>
                    <p class="font-bold">{{ t('billing.ordersEmpty') }}</p>
                </div>
            </div>
        </ion-content>
    </PageShell>
</template>
