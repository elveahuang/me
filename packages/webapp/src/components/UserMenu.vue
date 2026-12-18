<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { useI18n } from 'vue-i18n';
import { Link, useNavigate } from '@tanstack/vue-router';

/**
 * 用户菜单：头部右侧的纯头像下拉。
 * 登录态在此统一渲染「个人中心 / 管理后台 / 退出」（管理后台仅管理员可见），
 * 未登录时由外层直接展示登录、注册按钮。
 */
const { t } = useI18n();
const navigate = useNavigate();
const { session, signOut } = useSession();

/** 登出失败就地显示在菜单面板内（菜单保持打开、会话不清除） */
const { error: logoutError, show: showLogoutError } = useTransientError();

async function logout() {
    try {
        await signOut();
    } catch (e) {
        // 登出失败时保留本地会话并提示，不跳 /login，避免「退了还在线上」
        showLogoutError(extractApiError(e, t('common.error')));
        return;
    }
    await navigate({ to: '/login' });
}
</script>

<template>
    <UPopover v-if="session" :content="{ align: 'end', sideOffset: 8 }" :ui="{ content: 'w-[15rem] rounded-xl p-1' }">
        <button
            type="button"
            class="app-border-line app-bg-surface app-hover-border-brand rounded-full border p-0.5 transition-colors"
            :title="session.user.name"
            :aria-label="session.user.name"
        >
            <span class="app-text-on-brand app-bg-brand-gradient inline-flex h-7 w-7 items-center justify-center rounded-xl text-xs font-bold">{{
                session.user.name?.[0]?.toUpperCase() || 'U'
            }}</span>
        </button>

        <template #content>
            <div class="flex items-center gap-2.5 px-2 py-2">
                <span class="app-text-on-brand app-bg-brand-gradient inline-flex h-9 w-9 items-center justify-center rounded-xl text-sm font-bold">{{
                    session.user.name?.[0]?.toUpperCase() || 'U'
                }}</span>
                <div class="min-w-0">
                    <p class="truncate text-xs font-bold">{{ session.user.name }}</p>
                    <p class="app-text-faint truncate text-xs">{{ session.user.email }}</p>
                </div>
            </div>
            <div class="app-border-line my-1 border-t" />

            <Link
                to="/profile"
                class="app-text-soft app-hover-bg-surface-2 app-hover-text-strong flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors"
            >
                <AppIcon name="account-outline" :size="16" />
                <span>{{ t('nav.profile') }}</span>
            </Link>
            <Link
                v-if="session.user.role === 'admin'"
                to="/admin"
                class="app-text-soft app-hover-bg-surface-2 app-hover-text-strong flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold transition-colors"
            >
                <AppIcon name="shield-account-outline" :size="16" />
                <span>{{ t('nav.admin') }}</span>
            </Link>

            <div class="app-border-line my-1 border-t" />
            <UButton
                color="neutral"
                variant="ghost"
                block
                class="app-text-soft app-hover-bg-danger-soft app-hover-text-danger justify-start gap-2 px-3 py-2 text-xs font-semibold"
                @click="logout"
            >
                <AppIcon name="logout-variant" :size="16" />
                <span>{{ t('nav.logout') }}</span>
            </UButton>
            <UAlert v-if="logoutError" color="error" variant="soft" :ui="{ root: 'mx-1 mb-1 gap-1.5 rounded-lg p-2', description: 'text-xs leading-relaxed' }">
                <template #description>{{ logoutError }}</template>
            </UAlert>
        </template>
    </UPopover>
</template>
