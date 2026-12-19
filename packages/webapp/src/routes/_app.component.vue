<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

/**
 * 用户端外壳。
 *
 * 响应式策略：
 * - < lg：主导航收进右侧 USlideover 抽屉，头部保留 消息/语言/用户菜单，汉堡按钮固定在最右端。
 * - ≥ lg：导航平铺在头部（纯文字），外观设置收进 UPopover，抽屉按钮隐藏。
 */
import { Link, Outlet, useLocation } from '@tanstack/vue-router';
import { useAppLocale } from '~/composables/useAppLocale';
import { useLogout } from '~/composables/useLogout';

const { t, locale } = useI18n();
const { setLocale } = useAppLocale();
const { session, load } = useSession();
const siteTitle = useSiteSettings().siteTitle;

const location = useLocation();
const drawerOpen = ref(false);

/**
 * 未读消息角标。登录态就绪后取一次，客户端每 60 秒刷新。
 * shell-unread 是共享状态：个人中心的消息通知分区标记已读后同步更新此值。
 * 未登录或接口不可用时静默保持 0，不影响外壳可用性。
 */
const unreadCount = useState('shell-unread', () => useAppState().unread.value);

async function refreshUnread() {
    if (!session.value) {
        unreadCount.value = 0;
        return;
    }
    try {
        const res = await $fetch<{ unread: number }>('/api/notifications/unread');
        unreadCount.value = res.unread ?? 0;
    } catch {
        // 角标属于辅助信息，失败时不打扰用户
    }
}

let unreadTimer: ReturnType<typeof setInterval> | null = null;

function startUnreadPolling() {
    if (unreadTimer) return;
    unreadTimer = setInterval(() => void refreshUnread(), 60_000);
}

function stopUnreadPolling() {
    if (unreadTimer) {
        clearInterval(unreadTimer);
        unreadTimer = null;
    }
}

/** 后台标签页不产生轮询请求；回到前台时立即刷新一次再恢复定时器 */
function onVisibilityChange() {
    if (document.hidden) {
        stopUnreadPolling();
    } else {
        void refreshUnread();
        startUnreadPolling();
    }
}

/** 会话由 root loader 在 SSR 注入，客户端跨路由复用。 */
void load;

/** 主导航：首页即对话主体，用 Logo 表达；这里只放功能性入口（纯文字，无图标） */
const navLinks = computed(() => [
    { to: '/', label: t('nav.chat'), icon: 'chat-outline' },
    { to: '/chat', label: t('nav.agents'), icon: 'robot-outline' },
    { to: '/news', label: t('nav.news'), icon: 'newspaper-variant-outline' },
    { to: '/pricing', label: t('nav.pricing'), icon: 'crown-outline' },
]);

const primaryLinks = computed(() => navLinks.value.filter((link) => link.to !== '/'));

const otherLocale = computed(() => (locale.value === 'zh-CN' ? 'en-US' : 'zh-CN'));
const otherLocaleLabel = computed(() => (locale.value === 'zh-CN' ? 'English' : '简体中文'));

function switchLocale(next: 'zh-CN' | 'en-US' = otherLocale.value) {
    setLocale(next);
}

watch(
    () => location.value.href,
    () => (drawerOpen.value = false),
);

// 窄屏打开抽屉后视口变宽过 lg：抽屉被 lg:hidden 藏起但滚动锁/Tab 圈闭仍在，自动关闭
useCloseDrawerOnWide(drawerOpen);

// 进入个人中心即刷新角标（消息通知分区在其中，标记已读后由共享状态同步）
watch(
    () => location.value.pathname,
    (path) => {
        if (path === '/profile') void refreshUnread();
    },
);

onMounted(() => {
    void refreshUnread();
    startUnreadPolling();
    document.addEventListener('visibilitychange', onVisibilityChange);
});

onBeforeUnmount(() => {
    if (!import.meta.env.SSR) document.removeEventListener('visibilitychange', onVisibilityChange);
    stopUnreadPolling();
});

/** 登出失败的就地提示：外壳跨路由存续，靠 showTransient 的超时自动清除避免横幅常驻 */
const { error: shellError, show: showShellError } = useTransientError();
const { logout } = useLogout();

async function handleLogout() {
    // 先收起抽屉：失败横幅渲染在 main 里，抽屉连同遮罩不关会把它挡住。
    // 登出失败时保留本地会话并提示（useLogout 原样抛出），不跳 /login，避免「退了还在线上」
    drawerOpen.value = false;
    try {
        await logout();
    } catch (e) {
        showShellError(extractApiError(e, t('common.error')));
    }
}
</script>

<template>
    <div class="app-bg-surface-2 app-text-strong flex min-h-screen flex-col antialiased">
        <a
            href="#main"
            class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-100 focus:rounded-md focus:bg-[var(--app-primary-color)] focus:px-3 focus:py-1 focus:text-xs"
            >{{ t('common.skipToContent') }}</a
        >

        <header
            class="sticky top-0 z-30 border-b backdrop-blur-md"
            style="border-color: var(--app-border-color-subtle); background-color: color-mix(in oklab, var(--app-surface) 85%, transparent)"
        >
            <div class="mx-auto flex h-16 max-w-7xl items-center gap-2 px-4 sm:px-6">
                <Link to="/" class="group flex shrink-0 items-center gap-2.5">
                    <span
                        class="app-text-on-brand app-bg-brand-gradient inline-flex h-9 w-9 items-center justify-center rounded-xl text-sm font-bold shadow-xs transition-transform group-hover:scale-105"
                        >ME</span
                    >
                    <span class="app-text-brand hidden text-lg font-black tracking-tight sm:inline">{{ siteTitle }}</span>
                </Link>

                <!-- 桌面端主导航（纯文字） -->
                <nav class="ml-4 hidden items-center gap-1 lg:flex">
                    <Link
                        v-for="link in primaryLinks"
                        :key="link.to"
                        :to="link.to"
                        class="app-text-soft app-hover-bg-surface-2 app-hover-text-strong inline-flex items-center rounded-lg px-3 py-1 text-sm font-semibold transition-colors"
                        :active-props="{ class: 'app-bg-brand-soft app-text-brand-text' }"
                    >
                        <span>{{ link.label }}</span>
                    </Link>
                </nav>

                <div class="ml-auto flex items-center gap-1.5">
                    <!-- 消息入口（带未读角标），直达个人中心的消息通知分区 -->
                    <Link
                        v-if="session"
                        to="/profile/notifications"
                        class="app-text-soft app-hover-bg-surface-3 app-hover-text-strong relative inline-flex h-9 w-9 items-center justify-center gap-1 rounded-xl border border-transparent p-0 px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                        :title="t('notifications.title')"
                        :aria-label="t('notifications.title')"
                    >
                        <AppIcon name="bell-outline" :size="18" />
                        <span
                            v-if="unreadCount"
                            class="app-bg-danger app-text-xxs absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-bold text-white"
                        >
                            {{ unreadCount > 99 ? '99+' : unreadCount }}
                        </span>
                    </Link>

                    <!-- 外观设置：桌面端收进浮层，避免头部堆一排主题按钮 -->
                    <UPopover class="hidden lg:block" :content="{ align: 'end', sideOffset: 8 }" :ui="{ content: 'w-[18rem] rounded-xl p-1' }">
                        <UButton color="neutral" variant="ghost" square type="button" :title="t('common.theme')" :aria-label="t('common.theme')">
                            <AppIcon name="theme-light-dark" :size="18" />
                        </UButton>
                        <template #content>
                            <div class="p-1.5">
                                <ThemeSwitcher variant="panel" />
                            </div>
                        </template>
                    </UPopover>

                    <!-- 语言切换 -->
                    <UButton
                        color="neutral"
                        variant="ghost"
                        square
                        type="button"
                        :title="t('profile.languageSelect')"
                        :aria-label="t('common.switchToLocale', { locale: otherLocaleLabel })"
                        @click="switchLocale()"
                    >
                        <AppIcon name="translate" :size="18" />
                    </UButton>

                    <UserMenu />

                    <template v-if="!session">
                        <Link
                            to="/login"
                            class="app-text-soft app-hover-bg-surface-2 app-hover-text-strong hidden rounded-lg px-3 py-1 text-sm font-semibold transition-colors sm:inline-flex"
                            >{{ t('nav.login') }}</Link
                        >
                        <Link
                            to="/register"
                            class="app-bg-brand app-text-on-brand inline-flex items-center justify-center gap-1 rounded-xl border border-transparent px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap shadow-sm transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-55"
                            >{{ t('nav.register') }}</Link
                        >
                    </template>

                    <!-- 移动端汉堡菜单：固定在头部最右端；外层 lg:hidden 容器负责桌面端隐藏 -->
                    <div class="lg:hidden">
                        <UButton
                            color="neutral"
                            variant="ghost"
                            square
                            id="shell-drawer-trigger"
                            type="button"
                            :aria-label="t('common.openMenu')"
                            aria-controls="shell-drawer"
                            :aria-expanded="drawerOpen"
                            @click="drawerOpen = true"
                        >
                            <AppIcon name="menu" :size="20" />
                        </UButton>
                    </div>
                </div>
            </div>
        </header>

        <main id="main" class="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
            <!-- 全站宣传栏：位置选「全站」的内容在每个页面出现（组件自身在无内容时不渲染） -->
            <div class="mb-4">
                <BulletinBanner position="global" />
            </div>
            <UAlert v-if="shellError" color="error" variant="soft" class="mb-4">
                <template #description>{{ shellError }}</template>
            </UAlert>
            <Outlet />
        </main>

        <footer class="app-border-line border-t" style="border-color: var(--app-border-color-subtle)">
            <div class="app-text-faint mx-auto flex max-w-7xl flex-col items-center justify-between gap-3 px-4 py-6 text-xs sm:flex-row sm:px-6">
                <span>© {{ new Date().getFullYear() }} {{ siteTitle }}</span>
                <nav class="flex items-center gap-4">
                    <Link to="/pricing" class="app-hover-text-soft transition-colors">{{ t('nav.pricing') }}</Link>
                    <Link to="/" class="app-hover-text-soft transition-colors">{{ t('nav.chat') }}</Link>
                </nav>
            </div>
        </footer>

        <!-- 移动端导航抽屉：焦点圈闭、Esc、滚动锁与路由切换关闭统一交由 USlideover -->
        <USlideover
            id="shell-drawer"
            :open="drawerOpen"
            side="right"
            :title="t('common.navigation')"
            :ui="{ content: 'w-[min(19rem,82vw)] sm:max-w-none lg:hidden', body: 'space-y-4 p-4 sm:p-4' }"
            @update:open="(value: boolean) => (drawerOpen = value)"
        >
            <template #title>
                <span class="flex items-center gap-2.5">
                    <span class="app-text-on-brand app-bg-brand-gradient inline-flex h-8 w-8 items-center justify-center rounded-xl text-xs font-bold">ME</span>
                    <span class="text-sm font-black">{{ siteTitle }}</span>
                </span>
            </template>
            <template #body>
                <!-- 登录态摘要 -->
                <div v-if="session" class="app-border-line app-bg-surface-2 flex items-center gap-3 rounded-xl border p-3">
                    <span class="app-text-on-brand app-bg-brand-gradient inline-flex h-10 w-10 items-center justify-center rounded-xl text-sm font-bold">{{
                        session.user.name?.[0]?.toUpperCase() || 'U'
                    }}</span>
                    <div class="min-w-0">
                        <p class="truncate text-xs font-bold">{{ session.user.name }}</p>
                        <p class="app-text-faint truncate text-xs">{{ session.user.email }}</p>
                    </div>
                </div>

                <nav class="space-y-1">
                    <p class="text-xxs app-text-faint px-2 pb-1 font-bold tracking-wider uppercase">{{ t('common.navigation') }}</p>
                    <Link
                        v-for="link in navLinks"
                        :key="link.to"
                        :to="link.to"
                        class="app-text-soft app-hover-bg-surface-2 app-hover-text-strong flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors"
                        :active-props="{ class: 'app-bg-brand-soft app-text-brand-text font-extrabold' }"
                        @click="drawerOpen = false"
                    >
                        <AppIcon :name="link.icon" :size="17" />
                        <span>{{ link.label }}</span>
                    </Link>
                    <Link
                        v-if="session"
                        to="/profile"
                        class="app-text-soft app-hover-bg-surface-2 app-hover-text-strong flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors"
                        :active-props="{ class: 'app-bg-brand-soft app-text-brand-text font-extrabold' }"
                        @click="drawerOpen = false"
                    >
                        <AppIcon name="account-outline" :size="17" />
                        <span>{{ t('nav.profile') }}</span>
                    </Link>
                </nav>

                <div class="app-border-line border-t" />

                <div class="px-1">
                    <ThemeSwitcher variant="panel" />
                </div>

                <div class="app-border-line border-t" />

                <!-- 抽屉是导航面板而非 role=menu，这里不能标 menuitem -->
                <UButton color="neutral" variant="ghost" block class="justify-start gap-2 px-3 py-2 text-xs font-semibold" @click="switchLocale()">
                    <AppIcon name="translate" :size="17" />
                    <span>{{ otherLocaleLabel }}</span>
                </UButton>

                <UButton v-if="session" color="error" variant="ghost" block class="justify-start gap-2 px-3 py-2 text-xs font-semibold" @click="handleLogout">
                    <AppIcon name="logout-variant" :size="17" />
                    <span>{{ t('nav.logout') }}</span>
                </UButton>
                <div v-else class="flex flex-wrap items-center gap-2">
                    <UButton to="/login" color="neutral" variant="outline" block class="flex-1" @click="drawerOpen = false">{{ t('nav.login') }}</UButton>
                    <UButton to="/register" color="primary" variant="solid" block class="flex-1" @click="drawerOpen = false">{{ t('nav.register') }}</UButton>
                </div>
            </template>
        </USlideover>
    </div>
</template>
