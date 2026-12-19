<script setup lang="ts">
import { extractApiError, formatDate } from '@commons/contract';
import { useI18n } from 'vue-i18n';
const { confirmDialog } = useConfirm();

const { t } = useI18n();

interface AdminUser {
    id: string;
    name: string;
    email: string;
    role: string;
    banned: boolean | null;
    createdAt: string;
}

interface AdminUsersStats {
    total: number;
    adminCount: number;
    bannedCount: number;
}

interface AdminUsersResponse {
    users: AdminUser[];
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    stats: AdminUsersStats;
}

const users = ref<AdminUser[]>([]);
const stats = ref<AdminUsersStats | null>(null);
const pagination = ref({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
const q = ref('');
const loading = ref(true);
const loadError = ref('');
const roleFilter = ref('all');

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
    try {
        const res = await $fetch<AdminUsersResponse>('/api/admin/users', {
            query: {
                page,
                pageSize: pagination.value.pageSize,
                role: roleFilter.value === 'all' ? undefined : roleFilter.value,
                keyword: q.value.trim() || undefined,
            },
        });
        if (seq !== loadSeq) return;
        users.value = res.users;
        stats.value = res.stats;
        pagination.value = { page: res.page, pageSize: res.pageSize, total: res.total, totalPages: res.totalPages };
    } catch (e) {
        if (seq !== loadSeq) return;
        // 失败时清空并给出可见提示，避免列表空态被误读为「搜索无结果」
        users.value = [];
        stats.value = null;
        loadError.value = extractApiError(e, t('common.loadFailed'));
    } finally {
        if (seq === loadSeq) loading.value = false;
    }
}

onMounted(load);
onUnmounted(() => {
    if (searchTimer) clearTimeout(searchTimer);
});

/** 切换筛选条件后回到第一页，否则可能停在超出范围的页码上看到空列表 */
function applyFilter() {
    load(1);
}

function changeRoleFilter(role: string) {
    roleFilter.value = role;
    applyFilter();
}

function clearFilters() {
    q.value = '';
    roleFilter.value = 'all';
    applyFilter();
}

const hasFilters = computed(() => Boolean(q.value.trim() || roleFilter.value !== 'all'));

/** 成功提示(重置密码):就地展示,靠 useFlashSuccess 的定时器自动清除 */
const { success: flashMessage, flashSuccess } = useFlashSuccess();

/** 重置密码抽屉:走 Better Auth 的 /api/auth/admin/set-user-password(服务端 admin 插件内置,无需新接口) */
const resetTarget = ref<AdminUser | null>(null);
const resetForm = ref({ newPassword: '', confirmPassword: '', revokeSessions: true });
const resetting = ref(false);
const resetError = ref('');

function openResetPassword(u: AdminUser) {
    resetTarget.value = u;
    resetForm.value = { newPassword: '', confirmPassword: '', revokeSessions: true };
    resetError.value = '';
}

async function submitResetPassword() {
    const target = resetTarget.value;
    if (!target) return;
    resetError.value = '';
    // 与 Better Auth 默认的 password.minLength(8)保持一致,服务端 assertPasswordNotTooShort 还会再校验
    if (resetForm.value.newPassword.length < 8) {
        resetError.value = t('common.passwordMinLength');
        return;
    }
    if (resetForm.value.newPassword !== resetForm.value.confirmPassword) {
        resetError.value = t('common.passwordMismatch');
        return;
    }
    resetting.value = true;
    try {
        await $fetch('/api/auth/admin/set-user-password', {
            method: 'POST',
            body: { userId: target.id, newPassword: resetForm.value.newPassword },
        });
        // 重置密码的常见目的是让原凭据立即失效:不吊销旧会话的话,已登录设备仍可继续使用
        if (resetForm.value.revokeSessions) {
            await $fetch('/api/auth/admin/revoke-user-sessions', {
                method: 'POST',
                body: { userId: target.id },
            });
        }
        resetTarget.value = null;
        flashSuccess(t('adminForm.passwordResetDone'));
    } catch (e) {
        resetError.value = extractApiError(e, t('adminForm.operationFailed'));
    } finally {
        resetting.value = false;
    }
}

/**
 * 行内高危操作（改角色 / 封禁 / 解封 / 删除）的在途用户 id。
 * 请求期间全部行内按钮一并禁用：既挡住同一行的重复提交，也避免两个操作交错重拉列表时互相覆盖结果。
 */
const actingUserId = ref<string | null>(null);

/** 角色值 → i18n 键：确认文案里要点名目标角色 */
const ROLE_LABEL: Record<string, string> = { user: 'adminForm.roleUser', editor: 'adminForm.roleEditor', admin: 'adminForm.roleAdmin' };

/** 返回是否成功：调用方据此决定要不要把下拉框拨回原值 */
async function action(userId: string, act: string, extra?: Record<string, unknown>): Promise<boolean> {
    loadError.value = '';
    try {
        await $fetch('/api/admin/users/action', {
            method: 'POST',
            body: { userId, action: act, ...extra },
        });
        await load();
        return true;
    } catch (e) {
        // 失败必须重新拉取：否则下拉框停留在新选的角色上，看起来像改成功了
        loadError.value = extractApiError(e, t('adminForm.operationFailed'));
        await load();
        return false;
    }
}

async function setRole(user: AdminUser, event: Event) {
    const select = event.target as HTMLSelectElement;
    const role = select.value as 'admin' | 'editor' | 'user';
    /**
     * :value 是单向绑定：u.role 没变时 Vue 不会重新 patch 这个属性，取消或失败后
     * 下拉框会一直停在新选的选项上，看起来像已经改了，所以手动拨回服务端的真实角色。
     */
    const restore = () => {
        select.value = user.role;
    };
    if (role === user.role) return;
    if (actingUserId.value) {
        restore();
        return;
    }
    // 改角色直接决定对方能不能进管理后台，执行前必须点名用户与目标角色确认
    const confirmed = await confirmDialog(t('adminForm.userSetRoleConfirm', { email: user.email, role: t(ROLE_LABEL[role] ?? role) }), {
        tone: 'danger',
    });
    if (!confirmed) {
        restore();
        return;
    }
    actingUserId.value = user.id;
    try {
        const ok = await action(user.id, 'set-role', { role });
        if (!ok) restore();
    } finally {
        actingUserId.value = null;
    }
}

/** 封禁 / 解封共用：封禁会立刻切断对方对平台的访问，执行前点名用户确认 */
async function setBanned(user: AdminUser) {
    if (actingUserId.value) return;
    const banning = !user.banned;
    const message = banning ? t('adminForm.userBanConfirm', { email: user.email }) : t('adminForm.userUnbanConfirm', { email: user.email });
    if (!(await confirmDialog(message, banning ? { tone: 'danger' } : {}))) return;
    actingUserId.value = user.id;
    try {
        await action(user.id, banning ? 'ban' : 'unban');
    } finally {
        actingUserId.value = null;
    }
}

async function removeUser(user: AdminUser) {
    if (actingUserId.value) return;
    if (!(await confirmDialog(t('adminForm.userDeleteConfirm', { email: user.email }), { tone: 'danger' }))) return;
    actingUserId.value = user.id;
    loadError.value = '';
    try {
        await $fetch(`/api/admin/users/${encodeURIComponent(user.id)}`, { method: 'DELETE' });
        await load();
    } catch (e) {
        loadError.value = extractApiError(e, t('adminForm.deleteFailed'));
    } finally {
        actingUserId.value = null;
    }
}
</script>

<template>
    <div class="space-y-6">
        <UAlert color="success" variant="soft" v-if="flashMessage"
            ><template #description>{{ flashMessage }}</template></UAlert
        >
        <UAlert color="error" variant="soft" v-if="loadError"
            ><template #description
                >{{ loadError }} <button type="button" class="ml-2 underline hover:no-underline" @click="load()">{{ t('common.retry') }}</button></template
            ></UAlert
        >
        <div class="mb-0 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('nav.users') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.usersSubtitle') }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <UButton color="neutral" variant="outline" size="sm" type="button" @click="load()">🔄 {{ t('common.refresh') }}</UButton>
            </div>
        </div>

        <!-- 用户指标概览：全局聚合由服务端返回，数值统一深灰，仅「封禁」这一异常项用语义色 -->
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div
                class="app-border-line app-bg-surface flex items-start justify-between gap-3 rounded-2xl border p-4 shadow-sm transition-colors hover:border-[var(--app-border-color-strong)]"
            >
                <div>
                    <p class="text-xxs app-text-muted font-semibold">{{ t('admin.usersCount') }}</p>
                    <p class="app-text-strong mt-1 text-2xl leading-tight font-extrabold">{{ stats?.total ?? '-' }}</p>
                    <p class="app-text-faint mt-1 text-xs">{{ t('adminForm.statTotalUsersHint') }}</p>
                </div>
                <span class="app-bg-brand-soft app-text-brand-text flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">👥</span>
            </div>
            <div
                class="app-border-line app-bg-surface flex items-start justify-between gap-3 rounded-2xl border p-4 shadow-sm transition-colors hover:border-[var(--app-border-color-strong)]"
            >
                <div>
                    <p class="text-xxs app-text-muted font-semibold">{{ t('adminForm.statAdmins') }}</p>
                    <p class="app-text-strong mt-1 text-2xl leading-tight font-extrabold">{{ stats?.adminCount ?? '-' }}</p>
                    <p class="app-text-faint mt-1 text-xs">{{ t('adminForm.statAdminsHint') }}</p>
                </div>
                <span class="app-bg-brand-soft app-text-brand-text flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">🛡️</span>
            </div>
            <div
                class="app-border-line app-bg-surface flex items-start justify-between gap-3 rounded-2xl border p-4 shadow-sm transition-colors hover:border-[var(--app-border-color-strong)]"
            >
                <div>
                    <p class="text-xxs app-text-muted font-semibold">{{ t('adminForm.statBanned') }}</p>
                    <p class="app-text-strong app-text-danger mt-1 text-2xl leading-tight font-extrabold">{{ stats?.bannedCount ?? '-' }}</p>
                    <p class="app-text-faint mt-1 text-xs">{{ t('adminForm.statBannedHint') }}</p>
                </div>
                <span class="app-bg-brand-soft app-text-brand-text flex h-9 w-9 shrink-0 items-center justify-center rounded-xl">⛔</span>
            </div>
        </div>

        <!-- 角色筛选与搜索栏：关键字与角色都由服务端过滤 -->
        <div class="app-border-line app-bg-surface flex flex-col gap-3 rounded-2xl border p-3 shadow-sm sm:flex-row sm:items-center sm:justify-between">
            <div class="app-border-line app-bg-surface-2 inline-flex items-center gap-0.5 rounded-lg border p-0.5">
                <button
                    v-for="r in ['all', 'admin', 'editor', 'user']"
                    :key="r"
                    type="button"
                    class="text-xxs app-text-muted rounded-md px-2.5 py-1 font-bold transition-colors"
                    :aria-pressed="roleFilter === r"
                    @click="changeRoleFilter(r)"
                    :class="roleFilter === r ? 'app-bg-brand-soft app-text-brand-text font-bold' : ''"
                >
                    {{ r === 'all' ? t('common.all') : r.toUpperCase() }}
                </button>
            </div>

            <div class="relative w-full sm:w-72">
                <UInput
                    size="sm"
                    v-model="q"
                    :placeholder="t('admin.searchUsers')"
                    :aria-label="t('admin.searchUsers')"
                    class="w-full"
                    @input="onKeywordInput"
                    :ui="{ base: 'pr-8 text-xs' }"
                />
                <button
                    v-if="q"
                    type="button"
                    class="app-text-faint absolute top-1/2 right-2.5 -translate-y-1/2 text-xs hover:opacity-70"
                    :aria-label="t('common.clear')"
                    @click="clearFilters"
                >
                    ✕
                </button>
            </div>
        </div>

        <div class="app-border-line app-bg-surface w-full overflow-x-auto rounded-xl border">
            <table
                class="[&_thead]:app-bg-surface-2 [&_thead]:text-xxs [&_thead]:app-text-muted [&_tbody_tr+tr]:app-border-line [&_tbody_tr:hover]:app-bg-surface-2 w-full border-collapse text-xs [&_tbody_tr+tr]:border-t [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap [&_thead]:font-bold"
            >
                <thead>
                    <tr>
                        <th>{{ t('adminForm.colUser') }}</th>
                        <th>{{ t('adminForm.colEmail') }}</th>
                        <th>{{ t('adminForm.colRoles') }}</th>
                        <th>{{ t('common.status') }}</th>
                        <th>{{ t('adminForm.colRegisteredAt') }}</th>
                        <th class="text-right">{{ t('common.actions') }}</th>
                    </tr>
                </thead>
                <tbody>
                    <tr v-for="u in users" :key="u.id">
                        <td>
                            <div class="flex items-center gap-3">
                                <div
                                    class="app-text-on-brand app-bg-brand-gradient inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold"
                                >
                                    {{ u.name?.[0]?.toUpperCase() || 'U' }}
                                </div>
                                <span class="app-text-strong font-bold">{{ u.name }}</span>
                            </div>
                        </td>
                        <td class="app-text-soft font-medium">{{ u.email }}</td>
                        <td>
                            <select
                                :value="u.role"
                                :aria-label="t('adminForm.colRoles') + ' · ' + (u.name || u.email)"
                                :disabled="actingUserId !== null"
                                class="app-border-line app-bg-surface app-text-strong w-auto rounded-md border px-2 py-1 text-xs transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                                @change="setRole(u, $event)"
                            >
                                <option value="user">{{ t('adminForm.roleUser') }}</option>
                                <option value="editor">{{ t('adminForm.roleEditor') }}</option>
                                <option value="admin">{{ t('adminForm.roleAdmin') }}</option>
                            </select>
                        </td>
                        <td>
                            <UBadge
                                color="neutral"
                                variant="soft"
                                size="sm"
                                :class="u.banned ? 'app-bg-danger-soft app-text-danger' : 'app-bg-success-soft app-text-success'"
                                class="rounded-full"
                            >
                                {{ u.banned ? t('adminForm.userBanned') : t('adminForm.userActive') }}
                            </UBadge>
                        </td>
                        <td class="app-text-faint">{{ formatDate(u.createdAt) }}</td>
                        <td>
                            <div class="flex items-center justify-end gap-1">
                                <UButton color="neutral" variant="outline" size="sm" @click="openResetPassword(u)">
                                    {{ t('adminForm.resetPassword') }}
                                </UButton>
                                <UButton color="error" variant="soft" size="sm" v-if="!u.banned" :disabled="actingUserId !== null" @click="setBanned(u)">
                                    {{ t('adminForm.ban') }}
                                </UButton>
                                <UButton color="neutral" variant="outline" size="sm" v-else :disabled="actingUserId !== null" @click="setBanned(u)">{{
                                    t('adminForm.unban')
                                }}</UButton>
                                <UButton color="neutral" variant="ghost" size="sm" :disabled="actingUserId !== null" @click="removeUser(u)">{{
                                    t('common.delete')
                                }}</UButton>
                            </div>
                        </td>
                    </tr>
                    <tr v-if="!users.length && !loading">
                        <td colspan="6" class="whitespace-normal">
                            <!-- 区分「加载失败」与「筛选无结果」 -->
                            <div v-if="loadError" class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">⚠️</span>
                                <p class="app-text-strong app-text-danger text-sm font-bold">{{ loadError }}</p>
                                <button type="button" class="app-text-brand mt-2 cursor-pointer text-xs font-semibold hover:underline" @click="load()">
                                    {{ t('common.retry') }}
                                </button>
                            </div>
                            <div v-else class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">👥</span>
                                <p class="app-text-strong text-sm font-bold">{{ t('admin.noData') }}</p>
                                <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('adminForm.usersEmptyFiltered') }}</p>
                                <button
                                    v-if="hasFilters"
                                    type="button"
                                    class="app-text-brand mt-2 cursor-pointer text-xs font-semibold hover:underline"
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

        <!-- 重置密码抽屉：管理端统一右侧滑出，标题带目标用户（抽屉未打开时 resetTarget 为 null，绑定走可选链） -->
        <AdminDrawer
            :open="resetTarget !== null"
            :title="t('adminForm.resetPasswordFor', { name: resetTarget?.name || resetTarget?.email || '' })"
            @close="resetTarget = null"
        >
            <form class="space-y-3" @submit.prevent="submitResetPassword">
                <div class="app-border-line app-bg-surface-2 rounded-xl border p-3 text-xs">
                    <p class="app-text-strong font-bold">{{ resetTarget?.name }}</p>
                    <p class="app-text-faint mt-0.5">{{ resetTarget?.email }}</p>
                </div>
                <div>
                    <label class="app-text-soft mb-1 block text-xs font-bold" for="admin-reset-password">{{ t('adminForm.resetNewPassword') }}</label>
                    <UInput
                        size="sm"
                        id="admin-reset-password"
                        v-model="resetForm.newPassword"
                        type="password"
                        required
                        minlength="8"
                        autocomplete="new-password"
                    />
                </div>
                <div>
                    <label class="app-text-soft mb-1 block text-xs font-bold" for="admin-reset-confirm">{{ t('adminForm.resetConfirmPassword') }}</label>
                    <UInput
                        size="sm"
                        id="admin-reset-confirm"
                        v-model="resetForm.confirmPassword"
                        type="password"
                        required
                        minlength="8"
                        autocomplete="new-password"
                    />
                </div>
                <label class="flex items-start gap-2 text-xs">
                    <input v-model="resetForm.revokeSessions" type="checkbox" class="mt-0.5 size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                    <span class="app-text-soft">{{ t('adminForm.revokeUserSessions') }}</span>
                </label>

                <p v-if="resetError" class="text-xxs app-text-faint app-text-danger mt-1 leading-normal">{{ resetError }}</p>

                <div class="flex justify-end gap-2 pt-1">
                    <UButton color="neutral" variant="ghost" type="button" @click="resetTarget = null">{{ t('common.cancel') }}</UButton>
                    <UButton color="primary" variant="solid" type="submit" :disabled="resetting">
                        {{ resetting ? t('common.loading') : t('common.save') }}
                    </UButton>
                </div>
            </form>
        </AdminDrawer>

        <!-- 分页：总数与列表都由服务端返回，用户量增长后不再只看到最早的一页 -->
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
