<script setup lang="ts">
import { extractApiError, formatDateTime, formatYuan, orderStatusLabelKey, orderStatusTone } from '@commons/contract';
import { useI18n } from 'vue-i18n';
const { promptDialog, confirmDialog } = useConfirm();

const { t } = useI18n();

interface AdminOrderRow {
    id: string;
    orderNo: string;
    userEmail: string | null;
    planCode: string;
    period: string;
    amountCents: number;
    status: string;
    provider: string;
    providerTradeNo: string | null;
    paidAt: string | null;
    refundNo?: string | null;
    refundReason?: string | null;
    refundedAt?: string | null;
    createdAt: string;
}

/** 与 admin/orders.get.ts 的 stats 字段一一对应，营收/笔数由服务端 SQL 聚合 */
interface AdminOrderStats {
    total: number;
    paidCount: number;
    pendingCount: number;
    closedCount: number;
    refundedCount: number;
    paidAmountCents: number;
}

interface AdminOrdersResponse {
    orders: AdminOrderRow[];
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    stats: AdminOrderStats;
}

const orders = ref<AdminOrderRow[]>([]);
const stats = ref<AdminOrderStats | null>(null);
const pagination = ref({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
const loading = ref(true);
const loadError = ref('');
const statusFilter = ref('all');
const searchKeyword = ref('');
const dateFrom = ref('');
const dateTo = ref('');
const cleaning = ref(false);
/**
 * 退款流程（填写原因 → 二次确认 → 提交）全程置位：期间所有退款按钮一并禁用。
 * 只靠 refundingOrderNo 只挡得住请求本身，填写原因的那段时间里还能在另一行再点一次退款、叠开第二个弹窗。
 */
const refundBusy = ref(false);
/** 正在提交退款请求的订单号：只给这一行的按钮换「退款中…」文案 */
const refundingOrderNo = ref<string | null>(null);
const cleanMessage = ref('');
const cleanError = ref('');

/** 两个映射存的是 t() 的 i18n 键（而非文案），切换语言即时生效 */
const PERIOD_LABEL: Record<string, string> = { monthly: 'adminForm.orderPeriodMonthly', yearly: 'adminForm.orderPeriodYearly' };

const PROVIDER_LABEL: Record<string, string> = { wechat: 'adminForm.orderProviderWechat', mock: 'adminForm.orderProviderMock' };

/** 防抖定时器：输入关键字时避免每敲一个字就打一次接口，卸载时必须清理 */
let searchTimer: ReturnType<typeof setTimeout> | null = null;

function onKeywordInput() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        searchTimer = null;
        load(1);
    }, 350);
}

/** 翻页、筛选与搜索防抖共用 load()，旧请求后回会把上一个条件的结果写回来 */
let loadSeq = 0;

async function load(page = pagination.value.page) {
    const seq = ++loadSeq;
    loading.value = true;
    loadError.value = '';
    cleanMessage.value = '';
    try {
        const res = await $fetch<AdminOrdersResponse>('/api/admin/orders', {
            query: {
                page,
                pageSize: pagination.value.pageSize,
                status: statusFilter.value === 'all' ? undefined : statusFilter.value,
                keyword: searchKeyword.value.trim() || undefined,
                dateFrom: dateFrom.value || undefined,
                dateTo: dateTo.value || undefined,
            },
        });
        if (seq !== loadSeq) return;
        orders.value = res.orders;
        stats.value = res.stats;
        pagination.value = { page: res.page, pageSize: res.pageSize, total: res.total, totalPages: res.totalPages };
    } catch (e) {
        if (seq !== loadSeq) return;
        // 失败时必须给出可见提示：否则表格走空态分支，把「请求失败」显示成「没有订单」
        orders.value = [];
        stats.value = null;
        loadError.value = extractApiError(e, t('common.loadFailed'));
    } finally {
        if (seq === loadSeq) loading.value = false;
    }
}

/** 切换筛选条件后回到第一页，否则可能停在超出范围的页码上看到空列表 */
function applyFilter() {
    load(1);
}

function changeStatusFilter(status: string) {
    statusFilter.value = status;
    applyFilter();
}

function clearFilters() {
    searchKeyword.value = '';
    statusFilter.value = 'all';
    dateFrom.value = '';
    dateTo.value = '';
    applyFilter();
}

const hasFilters = computed(() => Boolean(searchKeyword.value.trim() || dateFrom.value || dateTo.value || statusFilter.value !== 'all'));

/** 清理超时未支付订单：渠道不可达时 pending 脏单没有其它自动出口 */
async function cleanStaleOrders() {
    if (cleaning.value) return;
    // 批量关单不可撤销，且会影响所有超时订单：执行前先确认
    if (!(await confirmDialog(t('admin.cleanStaleConfirm'), { tone: 'danger' }))) return;
    cleaning.value = true;
    cleanError.value = '';
    cleanMessage.value = '';
    try {
        const res = await $fetch<{ ok: boolean; closedCount: number }>('/api/admin/orders/clean-stale', { method: 'POST' });
        cleanMessage.value = res.closedCount > 0 ? t('admin.cleanStaleDone', { count: res.closedCount }) : t('admin.cleanStaleNone');
        await load(1);
    } catch (e) {
        cleanError.value = extractApiError(e, t('common.error'));
    } finally {
        cleaning.value = false;
    }
}

/** 管理员对已支付订单发起全额退款并收回该笔订单对应会员权益 */
async function refundOrder(order: AdminOrderRow) {
    if (refundBusy.value) return;
    refundBusy.value = true;
    try {
        const amount = formatYuan(order.amountCents);
        const reasonInput = await promptDialog(t('admin.refundPrompt', { orderNo: order.orderNo, amount }), {
            placeholder: t('admin.refundReasonPlaceholder'),
        });
        if (reasonInput === null) return;
        const reason = reasonInput.trim();
        /**
         * 退款不可逆且会收回会员权益：上面的输入框一按回车就返回，等于没有确认环节。
         * 执行前把订单号、金额与原因摆在一起再确认一次，避免填错单号或误触回车直接退款。
         */
        const confirmed = await confirmDialog(t('admin.refundConfirm', { orderNo: order.orderNo, amount, reason: reason || t('admin.refundNoReason') }), {
            tone: 'danger',
        });
        if (!confirmed) return;

        refundingOrderNo.value = order.orderNo;
        cleanError.value = '';
        cleanMessage.value = '';
        try {
            const res = await $fetch<{ ok: boolean; status: string; refundNo: string; refundStatus: string }>(
                `/api/admin/orders/${encodeURIComponent(order.orderNo)}/refund`,
                {
                    method: 'POST',
                    body: { reason: reason || undefined },
                },
            );
            cleanMessage.value =
                res.refundStatus === 'PROCESSING' ? t('admin.refundProcessing', { refundNo: res.refundNo }) : t('admin.refundDone', { orderNo: order.orderNo });
            await load(pagination.value.page);
        } catch (e) {
            cleanError.value = extractApiError(e, t('common.error'));
        } finally {
            refundingOrderNo.value = null;
        }
    } finally {
        refundBusy.value = false;
    }
}

onMounted(() => load(1));
onUnmounted(() => {
    if (searchTimer) clearTimeout(searchTimer);
});
</script>

<template>
    <div class="space-y-6">
        <UAlert color="error" variant="soft" v-if="loadError"
            ><template #description
                >{{ loadError }} <button type="button" class="ml-2 underline hover:no-underline" @click="load()">{{ t('common.retry') }}</button></template
            ></UAlert
        >
        <div class="mb-0 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('nav.orders') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.ordersSubtitle') }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <UButton color="neutral" variant="outline" size="sm" type="button" :disabled="cleaning" @click="cleanStaleOrders">
                    🧹 {{ cleaning ? t('common.loading') : t('admin.cleanStale') }}
                </UButton>
                <UButton color="neutral" variant="outline" size="sm" type="button" @click="load()">🔄 {{ t('common.refresh') }}</UButton>
            </div>
        </div>

        <UAlert color="success" variant="soft" v-if="cleanMessage"
            ><template #description>{{ cleanMessage }}</template></UAlert
        >
        <UAlert color="error" variant="soft" v-if="cleanError"
            ><template #description>{{ cleanError }}</template></UAlert
        >

        <!-- 汇总指标：数值统一深灰，状态色只在表格徽章上出现 -->
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div
                class="app-border-line app-bg-surface flex items-start justify-between gap-3 rounded-2xl border p-4 shadow-sm transition-colors hover:border-[var(--app-border-color-strong)]"
            >
                <div>
                    <p class="text-xxs app-text-muted font-semibold">{{ t('admin.totalRevenue') }}</p>
                    <p class="app-text-strong mt-1 text-2xl leading-tight font-extrabold tabular-nums">¥{{ formatYuan(stats?.paidAmountCents) }}</p>
                    <p class="app-text-faint mt-1 text-xs">{{ hasFilters ? t('admin.statsFiltered') : t('admin.revenueHint') }}</p>
                </div>
                <span class="app-bg-brand-soft app-text-brand-text flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">💰</span>
            </div>
            <div
                class="app-border-line app-bg-surface flex items-start justify-between gap-3 rounded-2xl border p-4 shadow-sm transition-colors hover:border-[var(--app-border-color-strong)]"
            >
                <div>
                    <p class="text-xxs app-text-muted font-semibold">{{ t('admin.paidOrders') }}</p>
                    <p class="app-text-strong mt-1 text-2xl leading-tight font-extrabold tabular-nums">{{ stats?.paidCount ?? 0 }}</p>
                    <p class="app-text-faint mt-1 text-xs">{{ t('admin.paidOrdersHint') }}</p>
                </div>
                <span class="app-bg-brand-soft app-text-brand-text flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">✅</span>
            </div>
            <div
                class="app-border-line app-bg-surface flex items-start justify-between gap-3 rounded-2xl border p-4 shadow-sm transition-colors hover:border-[var(--app-border-color-strong)]"
            >
                <div>
                    <p class="text-xxs app-text-muted font-semibold">{{ t('admin.pendingOrders') }}</p>
                    <p class="app-text-strong mt-1 text-2xl leading-tight font-extrabold tabular-nums">{{ stats?.pendingCount ?? 0 }}</p>
                    <p class="app-text-faint mt-1 text-xs">{{ t('admin.pendingOrdersHint') }}</p>
                </div>
                <span class="app-bg-brand-soft app-text-brand-text flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">⏳</span>
            </div>
            <div
                class="app-border-line app-bg-surface flex items-start justify-between gap-3 rounded-2xl border p-4 shadow-sm transition-colors hover:border-[var(--app-border-color-strong)]"
            >
                <div>
                    <p class="text-xxs app-text-muted font-semibold">{{ t('admin.refundedOrders') }}</p>
                    <p class="app-text-strong mt-1 text-2xl leading-tight font-extrabold tabular-nums">{{ stats?.refundedCount ?? 0 }}</p>
                    <p class="app-text-faint mt-1 text-xs">{{ t('admin.refundedOrdersHint') }}</p>
                </div>
                <span class="app-bg-brand-soft app-text-brand-text flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">↩️</span>
            </div>
        </div>

        <!-- 筛选与搜索工具条 -->
        <div class="app-border-line app-bg-surface flex flex-col gap-3 rounded-2xl border p-3 shadow-sm">
            <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div class="app-border-line app-bg-surface-2 inline-flex items-center gap-0.5 overflow-x-auto rounded-lg border p-0.5">
                    <button
                        v-for="st in ['all', 'paid', 'pending', 'closed', 'refunded']"
                        :key="st"
                        type="button"
                        class="text-xxs app-text-muted rounded-md px-2.5 py-1 font-bold transition-colors"
                        :aria-pressed="statusFilter === st"
                        @click="changeStatusFilter(st)"
                        :class="statusFilter === st ? 'app-bg-brand-soft app-text-brand-text font-bold' : ''"
                    >
                        {{ st === 'all' ? t('common.all') : t(orderStatusLabelKey(st)) }}
                    </button>
                </div>

                <div class="relative w-full lg:w-72">
                    <UInput
                        size="sm"
                        v-model="searchKeyword"
                        :placeholder="t('admin.searchOrders')"
                        :aria-label="t('admin.searchOrders')"
                        class="w-full"
                        @input="onKeywordInput"
                        :ui="{ base: 'pr-8 text-xs' }"
                    />
                    <button
                        v-if="searchKeyword"
                        type="button"
                        class="app-text-faint absolute top-1/2 right-2.5 -translate-y-1/2 text-xs hover:opacity-70"
                        :aria-label="t('common.clear')"
                        @click="
                            searchKeyword = '';
                            applyFilter();
                        "
                    >
                        ✕
                    </button>
                </div>
            </div>

            <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div class="flex flex-wrap items-center gap-2">
                    <span class="app-text-faint text-xs font-semibold">{{ t('admin.dateRange') }}</span>
                    <UInput
                        size="sm"
                        v-model="dateFrom"
                        type="date"
                        :aria-label="t('admin.dateFrom')"
                        class="w-auto"
                        @change="applyFilter"
                        :ui="{ base: 'text-xs' }"
                    />
                    <span class="app-text-faint text-xs">—</span>
                    <UInput
                        size="sm"
                        v-model="dateTo"
                        type="date"
                        :aria-label="t('admin.dateTo')"
                        class="w-auto"
                        @change="applyFilter"
                        :ui="{ base: 'text-xs' }"
                    />
                    <UButton color="neutral" variant="ghost" size="sm" v-if="hasFilters" type="button" @click="clearFilters">
                        {{ t('agents.resetFilter') }}
                    </UButton>
                </div>
                <p class="app-text-faint text-xs">
                    {{ t('admin.totalCount', { count: pagination.total }) }}
                </p>
            </div>
        </div>

        <!-- 订单列表表格 -->
        <div class="app-border-line app-bg-surface w-full overflow-x-auto rounded-xl border">
            <table
                class="[&_thead]:app-bg-surface-2 [&_thead]:text-xxs [&_thead]:app-text-muted [&_tbody_tr+tr]:app-border-line [&_tbody_tr:hover]:app-bg-surface-2 w-full border-collapse text-xs [&_tbody_tr+tr]:border-t [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap [&_thead]:font-bold"
            >
                <thead>
                    <tr>
                        <th>{{ t('billing.orderNo') }}</th>
                        <th>{{ t('adminForm.colUserEmail') }}</th>
                        <th>{{ t('nav.plans') }}</th>
                        <th>{{ t('adminForm.colPeriod') }}</th>
                        <th>{{ t('billing.amount') }}</th>
                        <th>{{ t('adminForm.colChannel') }}</th>
                        <th>{{ t('common.status') }}</th>
                        <th>{{ t('adminForm.colTradeNo') }}</th>
                        <th>{{ t('adminForm.colCreatedAt') }}</th>
                        <th class="text-right">{{ t('adminForm.actions') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="o in orders" :key="o.id">
                        <td class="app-text-strong font-mono font-bold">{{ o.orderNo }}</td>
                        <td class="app-text-soft font-medium">{{ o.userEmail || '—' }}</td>
                        <td>
                            <UBadge color="neutral" variant="soft" size="xs" class="rounded-full">{{ o.planCode }}</UBadge>
                        </td>
                        <td class="app-text-soft font-medium">{{ PERIOD_LABEL[o.period] ? t(PERIOD_LABEL[o.period]!) : o.period }}</td>
                        <td class="app-text-strong font-black tabular-nums">¥{{ formatYuan(o.amountCents) }}</td>
                        <td class="app-text-muted">{{ PROVIDER_LABEL[o.provider] ? t(PROVIDER_LABEL[o.provider]!) : o.provider }}</td>
                        <td>
                            <UBadge color="neutral" variant="soft" size="sm" :class="orderStatusTone(o.status)" class="rounded-full">
                                {{ t(orderStatusLabelKey(o.status)) }}
                            </UBadge>
                        </td>
                        <td
                            class="app-text-faint app-text-xxs max-w-[22rem] overflow-hidden font-mono text-ellipsis whitespace-nowrap"
                            :title="o.providerTradeNo || o.refundNo || ''"
                        >
                            <div>{{ o.providerTradeNo || '—' }}</div>
                            <div v-if="o.refundNo" class="app-text-xxs opacity-75">RF: {{ o.refundNo }}</div>
                        </td>
                        <td class="app-text-faint">{{ formatDateTime(o.createdAt) }}</td>
                        <td>
                            <div class="flex items-center justify-end gap-1">
                                <UButton
                                    color="error"
                                    variant="soft"
                                    size="sm"
                                    v-if="o.status === 'paid'"
                                    type="button"
                                    :disabled="refundBusy"
                                    @click="refundOrder(o)"
                                >
                                    {{ refundingOrderNo === o.orderNo ? t('admin.refunding') : t('admin.refundOrder') }}
                                </UButton>
                                <span v-else class="app-text-faint text-xs">—</span>
                            </div>
                        </td>
                    </tr>
                    <tr v-if="!orders.length && !loading">
                        <td colspan="10" class="whitespace-normal">
                            <!-- 加载失败与「筛选无结果」必须区分：否则用户会把故障当成没有数据 -->
                            <div v-if="loadError" class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">⚠️</span>
                                <p class="app-text-strong app-text-danger text-sm font-bold">{{ loadError }}</p>
                                <button type="button" class="app-text-brand mt-3 cursor-pointer text-xs font-semibold hover:underline" @click="load()">
                                    {{ t('common.retry') }}
                                </button>
                            </div>
                            <div v-else class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">🧾</span>
                                <p class="app-text-strong text-sm font-bold">{{ t('admin.noData') }}</p>
                                <p class="app-text-faint max-w-xs text-xs leading-normal">
                                    {{ hasFilters ? t('admin.noFilteredOrders') : t('admin.noOrders') }}
                                </p>
                                <button
                                    v-if="hasFilters"
                                    type="button"
                                    class="app-text-brand mt-3 cursor-pointer text-xs font-semibold hover:underline"
                                    @click="clearFilters"
                                >
                                    {{ t('agents.resetFilter') }}
                                </button>
                            </div>
                        </td>
                    </tr>
                </tbody>
            </table>
            <div v-if="loading" class="space-y-2 p-4">
                <USkeleton v-for="i in 3" :key="i" class="h-10 rounded-xl" />
            </div>
        </div>

        <!-- 分页：统计与列表都由服务端分页返回，订单量增长后不再只看到最早的一页 -->
        <div v-if="!loading && pagination.totalPages > 1" class="flex items-center justify-between">
            <p class="app-text-faint text-xs">{{ t('admin.pageOf', { page: pagination.page, total: pagination.totalPages }) }}</p>
            <div class="flex items-center gap-2">
                <UButton color="neutral" variant="outline" size="sm" type="button" :disabled="pagination.page <= 1" @click="load(pagination.page - 1)">
                    {{ t('admin.prevPage') }}
                </UButton>
                <UButton
                    color="neutral"
                    variant="outline"
                    size="sm"
                    type="button"
                    :disabled="pagination.page >= pagination.totalPages"
                    @click="load(pagination.page + 1)"
                >
                    {{ t('admin.nextPage') }}
                </UButton>
            </div>
        </div>
    </div>
</template>
