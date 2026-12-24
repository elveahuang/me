<script setup lang="ts">
import { extractApiError, formatYuan } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { adminQueries } from '~/lib/admin-queries';
import type { AdminPlan } from '~/types/admin';
const { confirmDialog } = useConfirm();

const { t } = useI18n();
const queryClient = useQueryClient();

const plansQuery = useQuery(adminQueries.plansList());
const plans = computed<AdminPlan[]>(() => (plansQuery.isError.value ? [] : (plansQuery.data.value ?? [])));
/** 列表加载中：首屏与每次重拉期间为 true，空数组不会先闪一下「暂无数据记录」 */
const loading = computed(() => plansQuery.isPending.value && !plansQuery.data.value);
const editing = ref<Partial<AdminPlan> | null>(null);
const errorMessage = ref<string | null>(null);
/** 提交中标记：抽屉页脚原本没有 disabled，双击会创建两条重复套餐 */
const saving = ref(false);

const form = reactive({
    code: '',
    name: '',
    description: '',
    /** 空串是 number 输入框「留空=不限量」的取值，不能当作 0 */
    chatQuotaPerDay: null as number | null | '',
    monthlyPriceYuan: '0',
    yearlyPriceYuan: '',
    enabled: true,
    sortOrder: 0,
});

watch(
    () => plansQuery.error.value,
    (err) => {
        if (err) errorMessage.value = extractApiError(err, t('common.loadFailed'));
    },
    { immediate: true },
);

async function invalidatePlans() {
    await queryClient.invalidateQueries({ queryKey: queryKeys.admin.plans.all });
    await queryClient.invalidateQueries({ queryKey: queryKeys.plans.all });
}

function reload() {
    void plansQuery.refetch();
}

function openCreate() {
    editing.value = {};
    Object.assign(form, {
        code: '',
        name: '',
        description: '',
        chatQuotaPerDay: null,
        monthlyPriceYuan: '0',
        yearlyPriceYuan: '',
        enabled: true,
        sortOrder: 0,
    });
    errorMessage.value = null;
}

function openEdit(plan: AdminPlan) {
    editing.value = plan;
    Object.assign(form, {
        code: plan.code,
        name: plan.name,
        description: plan.description,
        chatQuotaPerDay: plan.chatQuotaPerDay,
        monthlyPriceYuan: formatYuan(plan.monthlyPriceCents),
        yearlyPriceYuan: plan.yearlyPriceCents !== null ? formatYuan(plan.yearlyPriceCents) : '',
        enabled: plan.enabled,
        sortOrder: plan.sortOrder,
    });
    errorMessage.value = null;
}

async function save() {
    if (saving.value) return;
    errorMessage.value = null;
    if (!form.code.trim()) {
        errorMessage.value = t('adminForm.planErrCodeRequired');
        return;
    }
    if (!form.name.trim()) {
        errorMessage.value = t('adminForm.planErrNameRequired');
        return;
    }
    const monthlyPriceCents = Math.round(parseFloat(form.monthlyPriceYuan || '0') * 100);
    const yearlyPriceCents = form.yearlyPriceYuan.trim() ? Math.round(parseFloat(form.yearlyPriceYuan) * 100) : null;

    // 输入框清空后 v-model 给的是空串，Number('') 会得到 0：服务端 chatQuotaPerDay 要求
    // 正整数或 null，0 会被 .positive() 拒成 400，"留空不限"根本提交不出去。
    const quotaInput = form.chatQuotaPerDay;
    const chatQuotaPerDay = quotaInput === '' || quotaInput === null || quotaInput === undefined ? null : Number(quotaInput);
    if (chatQuotaPerDay !== null && (!Number.isInteger(chatQuotaPerDay) || chatQuotaPerDay < 1)) {
        errorMessage.value = t('adminForm.planErrQuotaPositive');
        return;
    }

    const sortOrder = Number(form.sortOrder);
    if (!Number.isInteger(sortOrder)) {
        errorMessage.value = t('adminForm.planErrSortInt');
        return;
    }

    if (Number.isNaN(monthlyPriceCents) || monthlyPriceCents < 0) {
        errorMessage.value = t('adminForm.planErrMonthlyNonNeg');
        return;
    }
    if (yearlyPriceCents !== null && (Number.isNaN(yearlyPriceCents) || yearlyPriceCents < 0)) {
        errorMessage.value = t('adminForm.planErrYearlyNonNeg');
        return;
    }

    saving.value = true;
    try {
        if (editing.value?.id) {
            await $fetch(`/api/admin/plans/${encodeURIComponent(editing.value.id)}`, {
                method: 'PATCH',
                body: {
                    name: form.name.trim(),
                    description: form.description.trim(),
                    chatQuotaPerDay,
                    monthlyPriceCents,
                    yearlyPriceCents,
                    enabled: form.enabled,
                    sortOrder,
                },
            });
        } else {
            await $fetch('/api/admin/plans', {
                method: 'POST',
                body: {
                    code: form.code.trim(),
                    name: form.name.trim(),
                    description: form.description.trim(),
                    chatQuotaPerDay,
                    monthlyPriceCents,
                    yearlyPriceCents,
                    enabled: form.enabled,
                    sortOrder,
                },
            });
        }
        editing.value = null;
        await invalidatePlans();
        reload();
    } catch (e) {
        // 直接读 e.data 在 e 为原生 Error 时会抛 TypeError，统一走契约层的归一化
        errorMessage.value = extractApiError(e, t('adminForm.saveFailed'));
    } finally {
        saving.value = false;
    }
}

async function remove(id: string) {
    if (!(await confirmDialog(t('adminForm.deleteConfirm')))) return;
    try {
        await $fetch(`/api/admin/plans/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await invalidatePlans();
        reload();
    } catch (e) {
        errorMessage.value = extractApiError(e, t('adminForm.deleteFailed'));
    }
}
</script>

<template>
    <div class="space-y-6">
        <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('nav.plans') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.plansSubtitle') }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <UButton color="primary" variant="solid" size="sm" @click="openCreate">+ {{ t('admin.addRecord') }}</UButton>
            </div>
        </div>

        <!-- 列表加载失败独立提示：否则表格空态会被读成「还没有套餐」 -->
        <UAlert color="error" variant="soft" v-if="errorMessage && !editing"
            ><template #description
                >{{ errorMessage }} <button type="button" class="ml-2 underline hover:no-underline" @click="reload">{{ t('common.retry') }}</button></template
            ></UAlert
        >

        <!-- 编辑 / 新建表单（右侧抽屉） -->
        <AdminDrawer :open="editing !== null" :title="editing?.id ? t('common.edit') : t('admin.addRecord')" width-class="sm:max-w-2xl" @close="editing = null">
            <div class="space-y-4">
                <UAlert color="error" variant="soft" v-if="errorMessage"
                    ><template #description>{{ errorMessage }}</template></UAlert
                >

                <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.planCodeLabel') }}</label>
                        <UInput
                            size="sm"
                            :aria-label="t('adminForm.planCodeLabel')"
                            v-model="form.code"
                            :disabled="Boolean(editing?.id)"
                            :placeholder="t('adminForm.planCodePlaceholder')"
                        />
                    </div>
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.planNameLabel') }}</label>
                        <UInput size="sm" :aria-label="t('adminForm.planNameLabel')" v-model="form.name" :placeholder="t('adminForm.planNamePlaceholder')" />
                    </div>
                </div>

                <div>
                    <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.planDescLabel') }}</label>
                    <UInput size="sm" :aria-label="t('adminForm.planDescLabel')" v-model="form.description" :placeholder="t('adminForm.planDescPlaceholder')" />
                </div>

                <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.planQuotaLabel') }}</label>
                        <UInput
                            size="sm"
                            :aria-label="t('adminForm.planQuotaLabel')"
                            :model-value="form.chatQuotaPerDay === null ? '' : String(form.chatQuotaPerDay)"
                            type="number"
                            :placeholder="t('adminForm.planQuotaPlaceholder')"
                            @update:model-value="
                                (value: string | number) =>
                                    (form.chatQuotaPerDay = value === '' || value === null || value === undefined ? null : Number(value))
                            "
                        />
                    </div>
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.planMonthlyLabel') }}</label>
                        <UInput size="sm" v-model="form.monthlyPriceYuan" type="number" step="0.01" :aria-label="t('adminForm.planMonthlyLabel')" />
                    </div>
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.planYearlyLabel') }}</label>
                        <UInput
                            size="sm"
                            :aria-label="t('adminForm.planYearlyLabel')"
                            v-model="form.yearlyPriceYuan"
                            type="number"
                            step="0.01"
                            :placeholder="t('adminForm.planYearlyPlaceholder')"
                        />
                    </div>
                </div>

                <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div>
                        <label class="app-text-soft mb-1 block text-xs font-bold">{{ t('adminForm.planSortLabel') }}</label>
                        <UInput size="sm" v-model="form.sortOrder" type="number" :aria-label="t('adminForm.planSortLabel')" />
                    </div>
                    <div class="flex items-center gap-2 pt-6">
                        <label class="app-text-soft flex cursor-pointer items-center gap-2 text-xs font-bold">
                            <input v-model="form.enabled" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                            <span>{{ t('adminForm.planEnabledLabel') }}</span>
                        </label>
                    </div>
                </div>
            </div>
            <template #footer>
                <UButton color="neutral" variant="ghost" :disabled="saving" @click="editing = null">{{ t('common.cancel') }}</UButton>
                <UButton color="primary" variant="solid" :disabled="saving" @click="save">
                    {{ saving ? t('common.loading') : t('common.save') }}
                </UButton>
            </template>
        </AdminDrawer>

        <!-- 套餐表格 -->
        <div class="app-border-line app-bg-surface w-full overflow-x-auto rounded-xl border">
            <table
                class="[&_thead]:app-bg-surface-2 [&_thead]:text-xxs [&_thead]:app-text-muted [&_tbody_tr+tr]:app-border-line [&_tbody_tr:hover]:app-bg-surface-2 w-full border-collapse text-xs [&_tbody_tr+tr]:border-t [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap [&_thead]:font-bold"
            >
                <thead>
                    <tr>
                        <th>{{ t('adminForm.planColCode') }}</th>
                        <th>{{ t('adminForm.planColName') }}</th>
                        <th>{{ t('adminForm.planColQuota') }}</th>
                        <th>{{ t('adminForm.planColMonthly') }}</th>
                        <th>{{ t('adminForm.planColYearly') }}</th>
                        <th>{{ t('adminForm.planColSort') }}</th>
                        <th>{{ t('common.status') }}</th>
                        <th class="text-right">{{ t('common.actions') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="p in plans" :key="p.id">
                        <td class="app-text-strong font-mono font-bold">{{ p.code }}</td>
                        <td>
                            <div class="app-text-strong font-bold">{{ p.name }}</div>
                            <div class="app-text-faint mt-0.5 max-w-xs truncate text-xs">{{ p.description }}</div>
                        </td>
                        <td class="app-text-soft font-semibold">{{ p.chatQuotaPerDay ?? t('adminForm.planQuotaUnlimited') }}</td>
                        <td class="app-text-strong font-black tabular-nums">¥{{ formatYuan(p.monthlyPriceCents) }}</td>
                        <td class="app-text-soft tabular-nums">{{ p.yearlyPriceCents !== null ? `¥${formatYuan(p.yearlyPriceCents)}` : '—' }}</td>
                        <td class="app-text-faint">{{ p.sortOrder }}</td>
                        <td>
                            <UBadge
                                color="neutral"
                                variant="soft"
                                size="sm"
                                :class="p.enabled ? 'app-bg-success-soft app-text-success' : 'app-bg-surface-3 app-text-muted'"
                                class="rounded-full"
                            >
                                {{ p.enabled ? t('common.enabled') : t('common.disabled') }}
                            </UBadge>
                        </td>
                        <td>
                            <div class="flex items-center justify-end gap-1">
                                <UButton color="primary" variant="soft" size="sm" @click="openEdit(p)">{{ t('common.edit') }}</UButton>
                                <UButton color="error" variant="soft" size="sm" v-if="p.code !== 'free'" @click="remove(p.id)">
                                    {{ t('common.delete') }}
                                </UButton>
                            </div>
                        </td>
                    </tr>
                    <!-- 空态只在「加载完成、没有套餐、也没有报错」时出现：条件写成 plans.length 会把空提示挂到有数据的表尾，
                         失败时只留上方的错误横幅与重试，避免「暂无数据记录」把接口故障读成真的没数据 -->
                    <tr v-if="!loading && !plans.length && !errorMessage">
                        <td colspan="8" class="whitespace-normal">
                            <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">📦</span>
                                <p class="app-text-strong text-sm font-bold">{{ t('admin.tableEmpty') }}</p>
                            </div>
                        </td>
                    </tr>
                </tbody>
            </table>
        </div>
    </div>
</template>
