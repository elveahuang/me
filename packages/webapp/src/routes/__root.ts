import { createRootRoute } from '@tanstack/vue-router';
import '~/assets/css/main.css';
import { getServerBootstrap } from '~/server/fns/session';

function buildColorModeScript(defaultThemeMode: string): string {
    return `(function(){try{var m=localStorage.getItem('nuxt-color-mode');if(m!=='light'&&m!=='dark'&&m!=='system'){var d=${JSON.stringify(defaultThemeMode)};m=d}var dark=m==='dark'||(m==='system'&&window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);var r=document.documentElement;r.classList.toggle('dark',dark);r.classList.toggle('light',!dark);r.setAttribute('data-me-color-mode',dark?'dark':'light')}catch(e){}})();`;
}

export const Route = createRootRoute({
    loader: () => getServerBootstrap(),
    head: ({ loaderData }) => {
        const bootstrap = loaderData
            ? {
                  session: loaderData.session?.user ? { user: loaderData.session.user } : null,
                  settings: loaderData.settings,
                  locale: loaderData.locale,
                  brand: loaderData.brand,
                  unread: loaderData.unread ?? 0,
              }
            : null;
        const bootstrapScript = bootstrap ? `window.__ME_BOOTSTRAP__=${JSON.stringify(bootstrap).replace(/</g, '\\u003c')};` : '';
        const defaultThemeMode = loaderData?.settings?.themeMode ?? 'system';
        const colorModeScript = buildColorModeScript(defaultThemeMode);
        const title = loaderData?.settings?.siteTitle ?? 'ME';
        return {
            meta: [
                { charSet: 'utf-8' },
                { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content' },
                { title },
            ],
            scripts: [{ children: `${bootstrapScript}${colorModeScript}` }],
        };
    },
});
