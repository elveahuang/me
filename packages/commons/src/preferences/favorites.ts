import { createStore, useSelector } from '@tanstack/vue-store';
import { shallowRef, type Ref } from 'vue';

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

export interface FavoritesState {
    ids: string[];
}

export interface FavoritesPersistence {
    read(): string[];
    write(ids: string[]): void;
}

const browserPersistence: FavoritesPersistence = {
    read: readFavorites,
    write: writeFavorites,
};

/**
 * 创建收藏 store 工厂（可注入持久化实现，便于测试）。
 * 状态以不可变数组存放；useFavorites() 通过 useSelector 按引用订阅。
 */
export function createFavoritesStore(persistence: FavoritesPersistence = browserPersistence) {
    const store = createStore<FavoritesState>({ ids: [] });
    let initialized = false;

    function init(): void {
        if (initialized || typeof window === 'undefined') return;
        initialized = true;
        store.setState(() => ({ ids: persistence.read() }));
        window.addEventListener('storage', (event) => {
            if (event.key === FAVORITES_STORAGE_KEY || event.key === LEGACY_MOBILE_FAVORITES_STORAGE_KEY) {
                store.setState(() => ({ ids: persistence.read() }));
            }
        });
    }

    function toggle(id: string): void {
        const current = store.get().ids;
        const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
        persistence.write(next);
        store.setState(() => ({ ids: next }));
    }

    function isFavorite(id: string): boolean {
        return store.get().ids.includes(id);
    }

    function getIds(): readonly string[] {
        return store.get().ids;
    }

    return { store, init, toggle, isFavorite, getIds };
}

const defaultStore = createFavoritesStore();

export function initFavoritesStore(): void {
    defaultStore.init();
}

export function useFavorites(): {
    favorites: Readonly<Ref<readonly string[]>>;
    toggleFavorite: (id: string) => void;
    isFavorite: (id: string) => boolean;
} {
    defaultStore.init();
    const favorites = useSelector(defaultStore.store, (state) => state.ids);
    return {
        favorites,
        toggleFavorite: defaultStore.toggle,
        isFavorite: defaultStore.isFavorite,
    };
}

/** 兼容旧导出：只读状态引用（随 store 更新，不依赖组件作用域） */
const favoritesStateRef = shallowRef<readonly string[]>(defaultStore.store.get().ids);
defaultStore.store.subscribe(() => {
    favoritesStateRef.value = defaultStore.store.get().ids;
});
export const favoritesState: Readonly<Ref<readonly string[]>> = favoritesStateRef;
