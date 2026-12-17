import { DEFAULT_BRAND, isThemeBrand, type ThemeBrand } from '@commons/contract';
import { computed, ref } from 'vue';
import { useSiteSettings } from './app-state';
import { readCookie } from './cookies';

const BRAND_COOKIE = 'ee_theme_brand';
const MODE_STORAGE_KEY = 'nuxt-color-mode';
const MODE_ATTR_KEY = 'data-me-color-mode';
const BRAND_CLASS_PREFIX = 'app-theme-';

export type ThemeMode = 'light' | 'dark' | 'system';

const brandState = ref<ThemeBrand | null>(null);
const modeState = ref<ThemeMode | null>(null);
let initialized = false;

function readStoredMode(defaultMode: string): ThemeMode {
    try {
        const value = localStorage.getItem(MODE_STORAGE_KEY);
        if (value === 'light' || value === 'dark' || value === 'system') return value;
    } catch {
        // ignore
    }
    return defaultMode === 'light' || defaultMode === 'dark' ? defaultMode : 'system';
}

export function brandClassName(brand: ThemeBrand): string {
    return `${BRAND_CLASS_PREFIX}${brand}`;
}

/** 共享主题通过 body.app-theme-* 切换品牌色；先移除旧品牌类再加新类 */
export function applyBrandToDocument(brand: ThemeBrand) {
    if (typeof document === 'undefined') return;
    const body = document.body;
    if (!body) return;
    for (const className of Array.from(body.classList)) {
        if (className.startsWith(BRAND_CLASS_PREFIX)) body.classList.remove(className);
    }
    body.classList.add(brandClassName(brand));
}

export function applyModeToDocument(mode: ThemeMode) {
    if (typeof document === 'undefined') return;
    const systemDark = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const dark = mode === 'dark' || (mode === 'system' && systemDark);
    const root = document.documentElement;
    root.classList.toggle('dark', dark);
    root.classList.toggle('light', !dark);
    root.setAttribute(MODE_ATTR_KEY, dark ? 'dark' : 'light');
}

function ensureClientInit(configuredMode: string, configuredBrand?: string) {
    if (initialized || typeof window === 'undefined') return;
    initialized = true;
    modeState.value = readStoredMode(configuredMode);
    applyModeToDocument(modeState.value);
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    media?.addEventListener?.('change', () => {
        if (modeState.value === 'system') applyModeToDocument('system');
    });
    const cookieBrand = readCookie(BRAND_COOKIE);
    if (isThemeBrand(cookieBrand)) brandState.value = cookieBrand;
    applyBrandToDocument(getServerBrand(configuredBrand, cookieBrand));
}

export function getServerBrand(configured: string | undefined, cookieBrand?: string | null): ThemeBrand {
    if (isThemeBrand(cookieBrand)) return cookieBrand;
    return isThemeBrand(configured) ? configured : DEFAULT_BRAND;
}

export function getServerMode(configured: string | undefined, serverMode?: string | null): ThemeMode {
    if (serverMode === 'light' || serverMode === 'dark' || serverMode === 'system') return serverMode;
    return configured === 'light' || configured === 'dark' ? configured : 'system';
}

/** Web 端主题状态（Nuxt UI + 共享 core.css 共用） */
export function useTheme() {
    const settings = useSiteSettings();
    ensureClientInit(settings.themeMode, settings.themeBrand);

    const fallbackBrand = getServerBrand(settings.themeBrand, null);
    const brand = computed<ThemeBrand>(() => brandState.value ?? fallbackBrand);
    const mode = computed<ThemeMode>(() => modeState.value ?? getServerMode(settings.themeMode, null));

    function setBrand(next: ThemeBrand) {
        brandState.value = next;
        applyBrandToDocument(next);
        document.cookie = `${BRAND_COOKIE}=${encodeURIComponent(next)}; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax`;
    }

    function setMode(next: ThemeMode) {
        modeState.value = next;
        try {
            localStorage.setItem(MODE_STORAGE_KEY, next);
        } catch {
            // ignore
        }
        applyModeToDocument(next);
    }

    return { brand, mode, setBrand, setMode };
}
