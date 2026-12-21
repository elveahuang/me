import ui from '@nuxt/ui/vite';
import tailwindcss from '@tailwindcss/vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import { tanstackStart } from '@tanstack/vue-start/plugin/vite';
import vue from '@vitejs/plugin-vue';
import vueJsx from '@vitejs/plugin-vue-jsx';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const root = fileURLToPath(new URL('.', import.meta.url));
const pathOf = (rel) => fileURLToPath(new URL(rel, import.meta.url)).replace(/\\/g, '/');
const appVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version;

export default defineConfig({
    // 构建期注入包版本号，前端展示/排障时与服务端版本对应
    define: {
        __APP_VERSION__: JSON.stringify(appVersion),
    },
    plugins: [
        tanstackStart(),
        ui({
            root,
            ui: {
                colors: {
                    primary: 'purple',
                    neutral: 'slate',
                },
                icons: {
                    arrowDown: 'i-mdi-arrow-down',
                    arrowLeft: 'i-mdi-arrow-left',
                    arrowRight: 'i-mdi-arrow-right',
                    arrowUp: 'i-mdi-arrow-up',
                    caution: 'i-mdi-alert-circle-outline',
                    check: 'i-mdi-check',
                    chevronDoubleLeft: 'i-mdi-chevron-double-left',
                    chevronDoubleRight: 'i-mdi-chevron-double-right',
                    chevronDown: 'i-mdi-chevron-down',
                    chevronLeft: 'i-mdi-chevron-left',
                    chevronRight: 'i-mdi-chevron-right',
                    chevronUp: 'i-mdi-chevron-up',
                    close: 'i-mdi-close',
                    copy: 'i-mdi-content-copy',
                    copyCheck: 'i-mdi-content-copy',
                    dark: 'i-mdi-moon-waning-crescent',
                    drag: 'i-mdi-drag',
                    edit: 'i-mdi-pencil',
                    ellipsis: 'i-mdi-dots-horizontal',
                    error: 'i-mdi-close-circle-outline',
                    external: 'i-mdi-open-in-new',
                    eye: 'i-mdi-eye',
                    eyeOff: 'i-mdi-eye-off',
                    file: 'i-mdi-file-outline',
                    folder: 'i-mdi-folder-outline',
                    folderOpen: 'i-mdi-folder-open-outline',
                    hash: 'i-mdi-pound',
                    info: 'i-mdi-information-outline',
                    light: 'i-mdi-white-balance-sunny',
                    loading: 'i-mdi-loading',
                    menu: 'i-mdi-menu',
                    minus: 'i-mdi-minus',
                    panelClose: 'i-mdi-chevron-double-left',
                    panelOpen: 'i-mdi-chevron-double-right',
                    plus: 'i-mdi-plus',
                    reload: 'i-mdi-refresh',
                    search: 'i-mdi-magnify',
                    stop: 'i-mdi-stop',
                    star: 'i-mdi-star',
                    success: 'i-mdi-check-circle-outline',
                    system: 'i-mdi-monitor',
                    tip: 'i-mdi-lightbulb-outline',
                    trash: 'i-mdi-delete-outline',
                    upload: 'i-mdi-tray-arrow-up',
                    warning: 'i-mdi-alert-outline',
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
                        from: pathOf('./src/lib/app-state.ts'),
                        imports: ['useAppState', 'useState', 'useSession', 'useSiteSettings'],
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
        tsconfigPaths: true,
    },
});
