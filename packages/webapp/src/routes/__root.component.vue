<script setup lang="ts">
import '~/assets/css/main.css';
import { computed, getCurrentInstance } from 'vue';
import { HeadContent, Html, Body, Outlet, Scripts, getRouteApi } from '@tanstack/vue-router';
import ui from '@nuxt/ui/vue-plugin';
import { createI18n } from 'vue-i18n';
import enUS from '~/locales/en-US';
import zhCN from '~/locales/zh-CN';
import { createAppState, provideAppState } from '~/lib/app-state';
import { NuxtLink } from '~/lib/router-compat';
import { isAppLocale, normalizeDefaultLocale, resolveClientLocale, type AppLocale } from '~/lib/i18n';

const rootData = getRouteApi('__root__').useLoaderData();
const data = computed(() => rootData.value);
const serverLocale: AppLocale = isAppLocale(data.value?.locale) ? data.value.locale : normalizeDefaultLocale(data.value?.settings?.defaultLocale);
const locale = typeof window === 'undefined' ? serverLocale : resolveClientLocale(serverLocale);
const brand = data.value?.brand ?? data.value?.settings?.themeBrand ?? 'green';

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
        app.component('NuxtLink', NuxtLink);
    }
}
</script>

<template>
    <Html :lang="locale" :data-brand="brand">
        <head>
            <HeadContent />
        </head>
        <Body>
            <UApp>
                <Outlet />
            </UApp>
            <Scripts />
        </Body>
    </Html>
</template>
