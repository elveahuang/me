import ui from '@nuxt/ui/vue-plugin';
import { RouterProvider } from '@tanstack/vue-router';
import { configureHydrationSuppressions, hydrateStart } from '@tanstack/vue-start/client';
import { createSSRApp, defineComponent, h } from 'vue';
import { createI18n } from 'vue-i18n';
import enUS from '~/locales/en-US';
import zhCN from '~/locales/zh-CN';
import { createAppState, provideAppState } from './lib/app-state';
import { clientState } from './lib/client-bootstrap';
import { resolveClientLocale } from './lib/i18n';
import { NuxtLink } from './lib/router-compat';

hydrateStart().then((router) => {
    const locale = resolveClientLocale(clientState.locale);
    const appState = createAppState({
        session: clientState.session.value,
        settings: clientState.settings,
        locale,
        brand: clientState.brand,
        unread: clientState.unread.value,
    });

    const Root = defineComponent({
        name: 'MeClientRoot',
        setup() {
            provideAppState(appState);
            return () => h(RouterProvider, { router: router as never });
        },
    });

    const app = createSSRApp(Root);
    app.use(ui);
    app.component('NuxtLink', NuxtLink);
    const i18n = createI18n({
        legacy: false,
        globalInjection: true,
        locale,
        fallbackLocale: 'zh-CN',
        messages: { 'zh-CN': zhCN, 'en-US': enUS },
    });
    app.use(i18n);
    configureHydrationSuppressions(app, router);
    app.mount('#__app');
});
