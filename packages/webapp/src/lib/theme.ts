import { DEFAULT_BRAND, isThemeBrand, type ThemeBrand } from '@commons/contract';
import { computed, ref } from 'vue';
import { useSiteSettings } from './app-state';
import { readCookie } from './cookies';

const BRAND_COOKIE = 'me_theme_brand';
/** 旧 cookie 名：只在读取时做一次性迁移，读到合法品牌后写回新名并删除它（服务端同样新名优先、旧名回退） */
const LEGACY_BRAND_COOKIE = 'ee_theme_brand';
const BRAND_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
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

/** 品牌偏好写回 cookie：服务端渲染首屏时读它来决定 body 上的主题类，一年有效 */
function writeBrandCookie(name: string, value: ThemeBrand) {
    document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${BRAND_COOKIE_MAX_AGE}; SameSite=Lax`;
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
    let cookieBrand = readCookie(BRAND_COOKIE);
    if (!isThemeBrand(cookieBrand)) {
        const legacyBrand = readCookie(LEGACY_BRAND_COOKIE);
        if (isThemeBrand(legacyBrand)) {
            // 旧名下已有的品牌偏好迁到新名：写回新 cookie 并把旧的置为过期删除，
            // 之后的请求服务端直接按新名读到，回退逻辑可以择期下线
            cookieBrand = legacyBrand;
            writeBrandCookie(BRAND_COOKIE, legacyBrand);
            document.cookie = `${LEGACY_BRAND_COOKIE}=; Path=/; Max-Age=0`;
        }
    }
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
        writeBrandCookie(BRAND_COOKIE, next);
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
