<script setup lang="ts">
import { computed, getCurrentInstance } from 'vue';
import { HeadContent, Html, Body, Outlet, Scripts } from '@tanstack/vue-router';
import ui from '@nuxt/ui/vue-plugin';
import { createI18n } from 'vue-i18n';
import enUS from '~/locales/en-US';
import zhCN from '~/locales/zh-CN';
import { createAppState, provideAppState } from '~/lib/app-state';
import { isAppLocale, normalizeDefaultLocale, resolveClientLocale, type AppLocale } from '~/lib/i18n';
import { brandClassName, getServerBrand } from '~/lib/theme';
import { Route as RootRoute } from './__root';

const rootData = RootRoute.useLoaderData();
const data = computed(() => rootData.value);
const serverLocale: AppLocale = isAppLocale(data.value?.locale) ? data.value.locale : normalizeDefaultLocale(data.value?.settings?.defaultLocale);
const locale = typeof window === 'undefined' ? serverLocale : resolveClientLocale(serverLocale);
const brand = getServerBrand(data.value?.settings?.themeBrand, data.value?.brand);
const brandClass = brandClassName(brand);
const ssrBrandClass = typeof window === 'undefined' ? brandClass : undefined;

if (typeof window === 'undefined') {
    const serverLocale: 'zh-CN' | 'en-US' = isAppLocale(data.value?.locale) ? data.value.locale : normalizeDefaultLocale(data.value?.settings?.defaultLocale);
    const appState = createAppState({
        session: data.value?.session?.user ? { user: data.value.session.user } : null,
        settings: data.value?.settings,
        locale: serverLocale,
        brand,
        unread: data.value?.unread ?? 0,
    });
    provideAppState(appState);
    const app = getCurrentInstance()?.appContext.app;
    if (app) {
        app.use(ui);
        const i18n = createI18n({
            legacy: false,
            globalInjection: true,
            locale,
            fallbackLocale: 'zh-CN',
            messages: { 'zh-CN': zhCN, 'en-US': enUS },
        });
        app.use(i18n);
    }
}
</script>

<template>
    <Html :lang="locale">
        <head>
            <HeadContent />
        </head>
        <!-- body 元素只在 SSR 阶段渲染；客户端 hydration 只挂载内层 div，避免把品牌类重复落到 div 上 -->
        <Body :class="ssrBrandClass">
            <UApp>
                <Outlet />
            </UApp>
            <Scripts />
        </Body>
    </Html>
</template>
