import { extractApiError } from '@commons/contract';
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue';

export interface PaginationState {
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
}

export interface PaginatedFetchResult<TItem, TMeta = undefined> {
    items: TItem[];
    total: number;
    page?: number;
    pageSize?: number;
    totalPages?: number;
    meta?: TMeta;
}

export interface UsePaginatedListOptions<TItem, TMeta = undefined> {
    pageSize?: number;
    debounceMs?: number;
    fallbackError: () => string;
    fetcher: (page: number, pageSize: number) => Promise<PaginatedFetchResult<TItem, TMeta>>;
    onBeforeLoad?: () => void;
    autoLoad?: boolean;
}

/**
 * 管理端分页列表通用状态机：
 * - 首帧即 loading=true，避免 SSR / 挂载前空态闪烁；
 * - loadSeq 单调序号防竞态，翻页/筛选/搜索防抖的旧响应不会覆盖新结果；
 * - 请求失败时清空列表与附属聚合，防止空态被误读为「无匹配数据」；
 * - 防抖定时器在组件卸载时自动清理。
 */
export function usePaginatedList<TItem, TMeta = undefined>(options: UsePaginatedListOptions<TItem, TMeta>) {
    const defaultPageSize = options.pageSize ?? 20;
    const debounceMs = options.debounceMs ?? 350;

    const items = ref<TItem[]>([]) as Ref<TItem[]>;
    const meta = ref<TMeta | null>(null) as Ref<TMeta | null>;
    const pagination = ref<PaginationState>({ page: 1, pageSize: defaultPageSize, total: 0, totalPages: 1 });
    const loading = ref(true);
    const loadError = ref('');

    let loadSeq = 0;
    let searchTimer: ReturnType<typeof setTimeout> | null = null;

    function cancelPendingSearch() {
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = null;
        }
    }

    async function load(targetPage = pagination.value.page) {
        const seq = ++loadSeq;
        loading.value = true;
        loadError.value = '';
        options.onBeforeLoad?.();
        try {
            const res = await options.fetcher(targetPage, pagination.value.pageSize);
            if (seq !== loadSeq) return;
            const nextPageSize = res.pageSize ?? pagination.value.pageSize;
            const nextPage = res.page ?? targetPage;
            const nextTotal = res.total;
            const nextTotalPages = res.totalPages ?? Math.max(1, Math.ceil(nextTotal / nextPageSize));
            items.value = res.items;
            meta.value = (res.meta ?? null) as TMeta | null;
            pagination.value = { page: nextPage, pageSize: nextPageSize, total: nextTotal, totalPages: nextTotalPages };
        } catch (e) {
            if (seq !== loadSeq) return;
            items.value = [];
            meta.value = null;
            loadError.value = extractApiError(e, options.fallbackError());
        } finally {
            if (seq === loadSeq) loading.value = false;
        }
    }

    /** 切换筛选条件后回到第一页，并取消尚未触发的搜索防抖 */
    function applyFilter() {
        cancelPendingSearch();
        void load(1);
    }

    /** 关键字输入防抖：延迟后回到第一页拉取 */
    function scheduleSearch() {
        cancelPendingSearch();
        searchTimer = setTimeout(() => {
            searchTimer = null;
            void load(1);
        }, debounceMs);
    }

    if (options.autoLoad !== false) {
        onMounted(() => void load(1));
    }
    onBeforeUnmount(cancelPendingSearch);

    return {
        items,
        meta,
        pagination,
        loading,
        loadError,
        load,
        applyFilter,
        scheduleSearch,
        cancelPendingSearch,
    };
}
