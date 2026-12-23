import { readonly, ref } from 'vue';

/** 收藏智能体：Web 与 Mobile 共用同一份持久化状态与响应式接口 */
export const FAVORITES_STORAGE_KEY = 'favorite_agents';
/** 迁移前的移动端旧键：仅作为读取回退，读到就写回新键并删除旧键 */
const LEGACY_MOBILE_FAVORITES_STORAGE_KEY = 'mobile_favorite_agents';

function readRaw(key: string): string | null {
    try {
        return localStorage.getItem(key);
    } catch {
        return null;
    }
}

function parseFavorites(raw: string | null): string[] {
    if (!raw) return [];
    try {
        const parsed: unknown = JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : [];
    } catch {
        return [];
    }
}

function readFavorites(): string[] {
    if (typeof window === 'undefined') return [];
    const current = readRaw(FAVORITES_STORAGE_KEY);
    if (current !== null) return parseFavorites(current);
    const legacy = readRaw(LEGACY_MOBILE_FAVORITES_STORAGE_KEY);
    if (legacy === null) return [];
    const migrated = parseFavorites(legacy);
    try {
        localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(migrated));
        localStorage.removeItem(LEGACY_MOBILE_FAVORITES_STORAGE_KEY);
    } catch {
        // 存储不可用时本次仍返回迁移后的值
    }
    return migrated;
}

function writeFavorites(ids: string[]): void {
    if (typeof window === 'undefined') return;
    try {
        localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(ids));
    } catch {
        // localStorage 不可用时仅保留内存态
    }
}

// 单页应用内共享同一份状态；跨标签页由 storage 事件同步
const favorites = ref<string[]>([]);
let initialized = false;

function ensureInitialized(): void {
    if (initialized || typeof window === 'undefined') return;
    initialized = true;
    favorites.value = readFavorites();
    window.addEventListener('storage', (event) => {
        if (event.key === FAVORITES_STORAGE_KEY || event.key === LEGACY_MOBILE_FAVORITES_STORAGE_KEY) {
            favorites.value = readFavorites();
        }
    });
}

export function initFavoritesStore(): void {
    ensureInitialized();
}

export function useFavorites() {
    ensureInitialized();

    function toggleFavorite(id: string): void {
        const current = favorites.value;
        const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
        writeFavorites(next);
        favorites.value = next;
    }

    function isFavorite(id: string): boolean {
        return favorites.value.includes(id);
    }

    return { favorites: readonly(favorites), toggleFavorite, isFavorite };
}

export { favorites as favoritesState };
