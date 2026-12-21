<script setup lang="ts">
import { formatDate, formatYuan, orderStatusLabelKey, orderStatusTone } from '@commons/contract';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const { orders } = useProfileData();

const orderList = computed(() => orders.value?.orders ?? []);
</script>

<template>
    <UCard :ui="{ body: 'p-0' }" class="p-6 sm:p-8">
        <h2 class="text-base font-black">{{ t('nav.orders') }}</h2>
        <p class="app-text-faint mt-0.5 text-xs">{{ t('profile.ordersHint') }}</p>

        <div class="mt-4 overflow-x-auto">
            <table
                v-if="orderList.length"
                class="[&_thead]:app-bg-surface-2 [&_thead]:text-xxs [&_thead]:app-text-muted [&_tbody_tr+tr]:app-border-line [&_tbody_tr:hover]:app-bg-surface-2 w-full border-collapse text-xs [&_tbody_tr+tr]:border-t [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap [&_thead]:font-bold"
            >
                <thead>
                    <tr>
                        <th>{{ t('billing.orderNo') }}</th>
                        <th>{{ t('profile.orderPeriod') }}</th>
                        <th>{{ t('billing.amount') }}</th>
                        <th>{{ t('profile.orderChannel') }}</th>
                        <th>{{ t('common.status') }}</th>
                        <th>{{ t('profile.orderCreatedAt') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="order in orderList" :key="order.id">
                        <td class="app-text-muted font-mono">{{ order.orderNo }}</td>
                        <td>{{ order.period === 'yearly' ? t('billing.yearly') : t('billing.monthly') }}</td>
                        <td class="font-black">¥{{ formatYuan(order.amountCents) }}</td>
                        <td>
                            <span v-if="order.provider === 'wechat'" class="app-text-brand">{{ t('billing.wechatPay') }}</span>
                            <span v-else-if="order.provider === 'mock'" class="app-text-soft">{{ t('billing.mockPay') }}</span>
                            <span v-else class="app-text-muted">{{ order.provider }}</span>
                        </td>
                        <td>
                            <span
                                :class="[
                                    'text-xxs inline-flex items-center gap-1 rounded-full px-2 py-0.5 leading-normal font-bold',
                                    orderStatusTone(order.status),
                                ]"
                                >{{ t(orderStatusLabelKey(order.status)) }}</span
                            >
                        </td>
                        <td class="app-text-faint">{{ formatDate(order.createdAt) }}</td>
                    </tr>
                </tbody>
            </table>
            <div v-else class="app-text-faint py-8 text-center text-xs">{{ t('profile.noOrders') }}</div>
        </div>
    </UCard>
</template>
