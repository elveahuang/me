// ============================================================
// 主题（浅色/深色 + gray/red/yellow/green/blue/purple 六色）
// ============================================================

export const THEME_BRANDS = ['gray', 'red', 'yellow', 'green', 'blue', 'purple'] as const;
export type ThemeBrand = (typeof THEME_BRANDS)[number];

export const THEME_MODES = ['light', 'dark', 'system'] as const;
export type ThemeMode = (typeof THEME_MODES)[number];

export const THEME_STORAGE_KEY = 'me_theme';
/** 迁移前的旧存储键：仅在读取时作为回退，写回一律使用 THEME_STORAGE_KEY */
export const LEGACY_THEME_STORAGE_KEY = 'ee_theme';
export const DEFAULT_BRAND: ThemeBrand = 'purple';
export const DEFAULT_MODE: ThemeMode = 'system';

export interface ThemeState {
    mode: ThemeMode;
    brand: ThemeBrand;
}

/**
 * 读取主题偏好并识别是否来自旧键。新键不存在而旧键存在时返回旧值并标记 migrated，
 * 调用方据此把值写回新键并删除旧键。入参是取值函数而不是 storage 对象，契约保持零 DOM 引用。
 */
export function readStoredTheme(get: (key: string) => string | null): { value: string | null; migrated: boolean } {
    const current = get(THEME_STORAGE_KEY);
    if (current) return { value: current, migrated: false };
    const legacy = get(LEGACY_THEME_STORAGE_KEY);
    return { value: legacy, migrated: legacy !== null };
}

export function isThemeBrand(value: unknown): value is ThemeBrand {
    return typeof value === 'string' && (THEME_BRANDS as readonly string[]).includes(value);
}

export function isThemeMode(value: unknown): value is ThemeMode {
    return typeof value === 'string' && (THEME_MODES as readonly string[]).includes(value);
}

/** 序列化为 `mode:brand`，供 cookie / localStorage 共用 */
export function serializeTheme(state: ThemeState): string {
    return `${state.mode}:${state.brand}`;
}

export function parseTheme(raw: string | null | undefined): ThemeState {
    if (!raw) return { mode: DEFAULT_MODE, brand: DEFAULT_BRAND };
    const [rawMode, rawBrand] = raw.split(':');
    return {
        mode: isThemeMode(rawMode) ? rawMode : DEFAULT_MODE,
        brand: isThemeBrand(rawBrand) ? rawBrand : DEFAULT_BRAND,
    };
}

/** mode + 系统偏好 → 是否应用深色 */
export function resolveDarkClass(mode: ThemeMode, prefersDark: boolean): boolean {
    if (mode === 'dark') return true;
    if (mode === 'light') return false;
    return prefersDark;
}

/** 主题品牌的展示信息（两端切换器共用） */
export const BRAND_PRESETS: { value: ThemeBrand; label: string; labelEn: string; swatch: string }[] = [
    // swatch 取各品牌自身的主色（core.css 中 body.app-theme-* 的 --app-primary-color），
    // 不能写成 var(--app-primary-color)，否则圆点会全部跟随当前品牌，失去预览作用。
    { value: 'gray', label: '灰色', labelEn: 'Gray', swatch: '#4b5563' },
    { value: 'red', label: '红色', labelEn: 'Red', swatch: '#b91c1c' },
    { value: 'yellow', label: '黄色', labelEn: 'Yellow', swatch: '#b45309' },
    { value: 'green', label: '绿色', labelEn: 'Green', swatch: '#047857' },
    { value: 'blue', label: '蓝色', labelEn: 'Blue', swatch: '#1d4ed8' },
    { value: 'purple', label: '紫色', labelEn: 'Purple', swatch: '#6d28d9' },
];

export const MODE_PRESETS: { value: ThemeMode; label: string; labelEn: string; icon: string }[] = [
    { value: 'light', label: '浅色', labelEn: 'Light', icon: '☀️' },
    { value: 'dark', label: '深色', labelEn: 'Dark', icon: '🌙' },
    { value: 'system', label: '跟随系统', labelEn: 'System', icon: '🖥️' },
];
