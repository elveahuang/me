import { readonly, ref, type Ref } from 'vue';
import { DEFAULT_BRAND, DEFAULT_MODE, resolveDarkClass, type ThemeBrand, type ThemeMode, type ThemeState } from '../contract/theme';

const BRAND_CLASS_PREFIX = 'app-theme-';

/**
 * 主题持久化策略：Web 使用 cookie + nuxt-color-mode + 服务端注入，
 * Mobile 使用 localStorage `me_theme`（旧键 ee_theme 读取迁移）。
 * 状态与 DOM 应用逻辑由本模块统一提供，两端只注入各自的读写方式。
 */
export interface ThemePersistence {
    load(): ThemeState;
    saveMode(mode: ThemeMode): void;
    saveBrand(brand: ThemeBrand): void;
}

/**
 * 把主题写到 document：
 * - `.dark` 类：Tailwind / Nuxt UI / Ionic 深色主题开关
 * - `ion-palette-dark`：Ionic 的深色调色板
 * - `body.app-theme-*`：品牌色（Web / Mobile 共用 core.css 令牌）
 * - `data-me-color-mode` 与 `color-scheme`：内联首屏脚本与原生控件跟随
 */
export function applyThemeToDocument(state: ThemeState, prefersDark: boolean): void {
    if (typeof document === 'undefined') return;
    const dark = resolveDarkClass(state.mode, prefersDark);
    const root = document.documentElement;
    root.classList.toggle('dark', dark);
    root.classList.toggle('light', !dark);
    root.classList.toggle('ion-palette-dark', dark);
    root.setAttribute('data-me-color-mode', dark ? 'dark' : 'light');
    root.style.colorScheme = dark ? 'dark' : 'light';
    const body = document.body;
    if (!body) return;
    for (const className of Array.from(body.classList)) {
        if (className.startsWith(BRAND_CLASS_PREFIX)) body.classList.remove(className);
    }
    body.classList.add(`${BRAND_CLASS_PREFIX}${state.brand}`);
}

function prefersDarkNow(): boolean {
    return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

export interface ThemeStore {
    readonly mode: Readonly<Ref<ThemeMode>>;
    readonly brand: Readonly<Ref<ThemeBrand>>;
    init(initial?: Partial<ThemeState>): void;
    setMode(mode: ThemeMode): void;
    setBrand(brand: ThemeBrand): void;
    toggleMode(): void;
    apply(): void;
}

/** 创建共享主题状态控制器；模块级单例由调用方（webapp/mobile 各自 bundle）持有 */
export function createThemeStore(persistence: ThemePersistence): ThemeStore {
    const mode = ref<ThemeMode>(DEFAULT_MODE);
    const brand = ref<ThemeBrand>(DEFAULT_BRAND);
    let initialized = false;

    function current(): ThemeState {
        return { mode: mode.value, brand: brand.value };
    }

    function apply() {
        applyThemeToDocument(current(), prefersDarkNow());
    }

    function init(initial?: Partial<ThemeState>) {
        const loaded = persistence.load();
        mode.value = initial?.mode ?? loaded.mode;
        brand.value = initial?.brand ?? loaded.brand;
        apply();
        if (initialized || typeof window === 'undefined') return;
        initialized = true;
        window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', () => {
            if (mode.value === 'system') apply();
        });
    }

    function setMode(next: ThemeMode) {
        mode.value = next;
        persistence.saveMode(next);
        apply();
    }

    function setBrand(next: ThemeBrand) {
        brand.value = next;
        persistence.saveBrand(next);
        apply();
    }

    function toggleMode() {
        const dark = resolveDarkClass(mode.value, prefersDarkNow());
        setMode(dark ? 'light' : 'dark');
    }

    return {
        mode: readonly(mode),
        brand: readonly(brand),
        init,
        setMode,
        setBrand,
        toggleMode,
        apply,
    };
}
