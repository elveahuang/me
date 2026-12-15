import ui from '@nuxt/ui/vite';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import { tanstackStart } from '@tanstack/vue-start/plugin/vite';
import vue from '@vitejs/plugin-vue';
import vueJsx from '@vitejs/plugin-vue-jsx';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const src = fileURLToPath(new URL('./src', import.meta.url));
const commons = fileURLToPath(new URL('../commons/src', import.meta.url));
const pathOf = (rel) => fileURLToPath(new URL(rel, import.meta.url)).replace(/\\/g, '/');

export default defineConfig({
    plugins: [
        tanstackStart(),
        ui({
            root,
            ui: {
                colors: {
                    primary: 'green',
                    neutral: 'slate',
                },
            },
            autoImport: {
                imports: [
                    'vue',
                    {
                        from: pathOf('./src/lib/http.ts'),
                        imports: ['$fetch'],
                    },
                    {
                        from: pathOf('./src/lib/router-compat.ts'),
                        imports: ['useRoute', 'useRouter', 'navigateTo', 'definePageMeta', 'useRouteParams'],
                    },
                    {
                        from: pathOf('./src/lib/app-state.ts'),
                        imports: ['useAppState', 'useState', 'useSession', 'useSiteSettings', 'useInitialLocale', 'useInitialBrand'],
                    },
                    {
                        from: pathOf('./src/lib/theme.ts'),
                        imports: ['useTheme'],
                    },
                    {
                        from: pathOf('./src/composables/useAppLocale.ts'),
                        imports: ['useAppLocale'],
                    },
                    {
                        from: pathOf('./src/utils/auth-client.ts'),
                        imports: ['authClient'],
                    },
                    {
                        from: pathOf('./src/lib/head.ts'),
                        imports: ['useHead', 'useSeoMeta'],
                    },
                    {
                        from: pathOf('./src/lib/profile-data.ts'),
                        imports: ['useProfileData'],
                    },
                ],
                dirs: [pathOf('./src/composables')],
                dts: pathOf('./src/auto-imports.d.ts'),
                vueTemplate: true,
                eslintrc: {
                    enabled: false,
                },
            },
            components: {
                dirs: [pathOf('./src/components')],
                deep: true,
                dts: pathOf('./src/components.d.ts'),
            },
            colorMode: false,
            router: false,
        }),
        tailwindcss(),
        tanstackRouter({
            target: 'vue',
            autoCodeSplitting: true,
        }),
        vue(),
        vueJsx(),
    ],
    resolve: {
        alias: {
            '~': src,
            '@': src,
            '@commons': commons,
            '@commons/contract': pathOf('../commons/src/contract/index.ts'),
            '@commons/markdown-export': pathOf('../commons/src/markdown-export.ts'),
        },
    },
});
