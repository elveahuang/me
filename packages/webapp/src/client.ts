import { initFavoritesStore } from '@commons/preferences';
import ui from '@nuxt/ui/vue-plugin';
import { VueQueryPlugin, type QueryClient } from '@tanstack/vue-query';
import { RouterProvider } from '@tanstack/vue-router';
import { configureHydrationSuppressions, hydrateStart } from '@tanstack/vue-start/client';
import { createSSRApp, defineComponent, h } from 'vue';
import { createI18n } from 'vue-i18n';
import enUS from '~/locales/en-US';
import zhCN from '~/locales/zh-CN';
import { createAppState, provideAppState } from './lib/app-state';
import { clientState } from './lib/client-bootstrap';
import { resolveClientLocale } from './lib/i18n';

initFavoritesStore();

hydrateStart().then((router) => {
    const locale = resolveClientLocale(clientState.locale);
    const appState = createAppState({
        session: clientState.session.value,
        settings: clientState.settings,
        locale,
        brand: clientState.brand,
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
    // SSR 的 QueryClient 由 router 的 SSR 集成注入（useQueryClient 可读取），客户端复用 router context 上的同一实例
    const routerContext = router.options.context as { queryClient?: QueryClient } | undefined;
    app.use(VueQueryPlugin, { queryClient: routerContext?.queryClient });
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
