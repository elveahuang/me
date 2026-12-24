<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useI18n } from 'vue-i18n';
import { Link, Outlet, useLocation, useNavigate } from '@tanstack/vue-router';
import { useQuery } from '@tanstack/vue-query';
import { $fetch } from '~/lib/http';
import { provideProfileData, type ProfilePageData } from '~/lib/profile-data';
import { useTransientError } from '~/composables/useTransientError';
import { useLogout } from '~/composables/useLogout';
import { useUnreadCount } from '~/composables/useUnreadCount';
import { Route } from './profile';
const { confirmDialog } = useConfirm();

const { t } = useI18n();
const location = useLocation();
const navigate = useNavigate();
const { session } = useSession();
const { logout } = useLogout();

const loaderData = Route.useLoaderData();

const meQuery = useQuery({
    queryKey: queryKeys.me(),
    queryFn: ({ signal }) => $fetch<ProfilePageData['me']>('/api/me', { signal }),
    initialData: loaderData.value?.meFailed ? undefined : (loaderData.value?.me ?? undefined),
});

const ordersQuery = useQuery({
    queryKey: queryKeys.billing.orders(),
    queryFn: ({ signal }) => $fetch<ProfilePageData['orders']>('/api/billing/orders', { signal }),
    initialData: loaderData.value?.ordersFailed ? undefined : (loaderData.value?.orders ?? undefined),
});

const meData = computed(() => meQuery.data.value ?? null);
const ordersData = computed(() => ordersQuery.data.value ?? null);
provideProfileData({ me: meData, orders: ordersData });

async function retryProfile() {
    await Promise.all([meQuery.refetch(), ordersQuery.refetch()]);
}

const profileError = computed(() => {
    const failed =
        meQuery.error.value ||
        ordersQuery.error.value ||
        (!meQuery.data.value && loaderData.value?.meFailed) ||
        (!ordersQuery.data.value && loaderData.value?.ordersFailed);
    return failed ? t('common.loadFailed') : '';
});
const membership = computed(() => meData.value?.membership ?? null);
const { unread: unreadCount } = useUnreadCount();

const menuItems = computed(() => [
    { to: '/profile', label: t('profile.tabOverview'), icon: 'view-dashboard-outline', exact: true, showUnread: false },
    { to: '/profile/preferences', label: t('profile.tabPreferences'), icon: 'cog-outline', exact: false, showUnread: false },
    { to: '/profile/orders', label: t('profile.tabOrders'), icon: 'receipt-text-outline', exact: false, showUnread: false },
    { to: '/profile/notifications', label: t('notifications.title'), icon: 'bell-outline', exact: false, showUnread: true },
]);

function isActive(item: { to: string; exact: boolean }) {
    return item.exact ? location.value.pathname === item.to : location.value.pathname.startsWith(item.to);
}

watch(
    () => (location.value.search as Record<string, unknown>).section,
    (section) => {
        const legacySection = String(section ?? '');
        if (!legacySection) return;
        const target = ['preferences', 'orders', 'notifications'].includes(legacySection) ? `/profile/${legacySection}` : '/profile';
        void navigate({ href: target, replace: true });
    },
    { immediate: true },
);

const { error: logoutError, show: showLogoutError } = useTransientError();

async function logoutWithConfirm() {
    if (!(await confirmDialog(t('profile.logoutConfirm')))) return;
    try {
        await logout();
    } catch (e) {
        showLogoutError(extractApiError(e, t('common.error')));
    }
}
</script>

<template>
    <div class="mx-auto max-w-5xl space-y-7">
        <UAlert color="error" variant="soft" v-if="profileError"
            ><template #description
                ><div class="flex flex-wrap items-center justify-between gap-3">
                    <span>{{ profileError }}</span>
                    <UButton color="neutral" variant="outline" type="button" class="shrink-0 py-1" @click="retryProfile">{{ t('common.retry') }}</UButton>
                </div></template
            ></UAlert
        >
        <UAlert color="error" variant="soft" v-if="logoutError"
            ><template #description>{{ logoutError }}</template></UAlert
        >

        <div class="app-border-line app-bg-surface flex flex-col gap-6 rounded-2xl border p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:p-8">
            <div class="flex items-center gap-5">
                <div class="app-text-on-brand app-bg-brand-gradient inline-flex h-16 w-16 items-center justify-center rounded-xl text-2xl font-bold">
                    {{ session?.user.name?.[0]?.toUpperCase() || 'U' }}
                </div>
                <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-2">
                        <h1 class="truncate text-xl font-black">{{ session?.user.name }}</h1>
                        <UBadge color="error" variant="soft" size="sm" v-if="session?.user.role === 'admin'" class="rounded-full uppercase">Admin</UBadge>
                        <UBadge color="primary" variant="soft" size="sm" v-if="membership?.plan" class="rounded-full">{{ membership.plan.name }}</UBadge>
                    </div>
                    <p class="app-text-faint mt-1 truncate text-xs">{{ session?.user.email }}</p>
                </div>
            </div>

            <div class="flex flex-wrap items-center gap-2.5">
                <Link
                    v-if="session?.user.role === 'admin'"
                    to="/admin"
                    class="app-bg-surface app-text-strong app-border-line-strong app-hover-text-brand inline-flex items-center justify-center gap-1 rounded-xl border px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                    >{{ t('nav.admin') }}</Link
                >
                <ProfileChangePassword />
                <UButton color="error" variant="soft" @click="logoutWithConfirm">{{ t('nav.logout') }}</UButton>
            </div>
        </div>

        <div class="md:flex md:items-start md:gap-6">
            <aside class="shrink-0 max-md:mb-4 md:sticky md:top-20 md:w-52">
                <nav class="app-border-line app-bg-surface-2 rounded-xl border p-1.5 md:p-2" :aria-label="t('profile.title')">
                    <div class="max-md:flex max-md:gap-1 max-md:overflow-x-auto md:space-y-1">
                        <Link
                            v-for="item in menuItems"
                            :key="item.to"
                            :to="item.to"
                            class="app-text-soft app-hover-bg-surface-2 app-hover-text-strong flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors max-md:whitespace-nowrap"
                            :class="{ 'app-bg-brand-soft app-text-brand-text font-extrabold': isActive(item) }"
                            :aria-current="isActive(item) ? 'true' : undefined"
                        >
                            <AppIcon :name="item.icon" :size="17" />
                            <span>{{ item.label }}</span>
                            <UBadge
                                color="error"
                                variant="soft"
                                size="sm"
                                v-if="item.showUnread && unreadCount > 0"
                                class="app-text-xxs ml-auto rounded-full px-1.5 max-md:ml-1"
                            >
                                {{ unreadCount > 99 ? '99+' : unreadCount }}
                            </UBadge>
                        </Link>
                    </div>
                </nav>
            </aside>

            <div class="min-w-0 flex-1">
                <Outlet />
            </div>
        </div>
    </div>
</template>
