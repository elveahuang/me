import {
    DEFAULT_BRAND,
    DEFAULT_MODE,
    LEGACY_THEME_STORAGE_KEY,
    parseTheme,
    readStoredTheme,
    serializeTheme,
    THEME_STORAGE_KEY,
    type ThemeBrand,
    type ThemeMode,
    type ThemeState,
} from '@commons/contract';
import { createThemeStore } from '@commons/theme/store';

/**
 * 移动端主题：与 webapp 使用同一套契约（浅色/深色/跟随系统 + 六色品牌），
 * 状态存 localStorage，通过 body.app-theme-* 与 .dark / .ion-palette-dark 生效。
 *
 * 状态机与 DOM 应用逻辑复用 `@commons/theme/store`，这里只提供移动端的持久化策略。
 */

/**
 * 读取本地主题偏好。存储键已从 ee_theme 改名为 me_theme（与 index.html 的内联脚本同一规则）：
 * 新键不存在而旧键存在时，把规范化后的值写回新键并删除旧键，之后的读取不再经过回退。
 */
function readStored(): { mode: ThemeMode; brand: ThemeBrand } {
    let raw: string | null = null;
    let migrated = false;
    try {
        const stored = readStoredTheme((key) => localStorage.getItem(key));
        raw = stored.value;
        migrated = stored.migrated;
    } catch {
        return { mode: DEFAULT_MODE, brand: DEFAULT_BRAND };
    }
    const parsed = parseTheme(raw);
    if (migrated) {
        try {
            localStorage.setItem(THEME_STORAGE_KEY, serializeTheme(parsed));
            localStorage.removeItem(LEGACY_THEME_STORAGE_KEY);
        } catch {
            // 存储不可用时跳过迁移：本次会话内主题已生效，只是下次仍从旧键读
        }
    }
    return parsed;
}

function persist(state: ThemeState) {
    try {
        localStorage.setItem(THEME_STORAGE_KEY, serializeTheme(state));
    } catch {
        // localStorage 不可用时忽略
    }
}

const store = createThemeStore({
    load: readStored,
    saveMode: (mode) => persist({ mode, brand: store.brand.value }),
    saveBrand: (brand) => persist({ mode: store.mode.value, brand }),
});

/** 在应用挂载前调用，读取本地设置并立即上色，避免首屏闪烁 */
export function initTheme() {
    store.init();
}

export function useTheme() {
    return {
        mode: store.mode,
        brand: store.brand,
        setMode: store.setMode,
        setBrand: store.setBrand,
        toggleMode: store.toggleMode,
    };
}
