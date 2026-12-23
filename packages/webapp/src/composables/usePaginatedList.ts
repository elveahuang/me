import { extractApiError } from '@commons/contract';
import { keepPreviousData, useQuery } from '@tanstack/vue-query';
import { computed, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from 'vue';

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
    /** 查询键前缀（如 queryKeys.admin.users.all），用于跨组件缓存命中与按域失效 */
    queryKey?: readonly unknown[];
    /** 额外随筛选变化参与缓存/请求的参数（可选；未提供时由 applyFilter/scheduleSearch 显式递增版本） */
    filters?: () => Record<string, unknown>;
    pageSize?: number;
    debounceMs?: number;
    fallbackError: () => string;
    fetcher: (page: number, pageSize: number, signal?: AbortSignal) => Promise<PaginatedFetchResult<TItem, TMeta>>;
    onBeforeLoad?: () => void;
    autoLoad?: boolean;
}

/**
 * 管理端分页列表通用状态机（基于 TanStack Query）：
 * - queryKey 随页码与筛选版本变化，自动取消旧请求并按请求代次丢弃迟到结果；
 * - 翻页保留上一页占位数据（keepPreviousData），请求失败时列表与聚合清空；
 * - 防抖定时器在组件卸载时自动清理；
 * - 保留原有 load/applyFilter/scheduleSearch 接口，既有页面无需改写。
 */
export function usePaginatedList<TItem, TMeta = undefined>(options: UsePaginatedListOptions<TItem, TMeta>) {
    const defaultPageSize = options.pageSize ?? 20;
    const debounceMs = options.debounceMs ?? 350;

    const page = ref(1);
    const filterVersion = ref(0);
    let searchTimer: ReturnType<typeof setTimeout> | null = null;

    function cancelPendingSearch() {
        if (searchTimer) {
            clearTimeout(searchTimer);
            searchTimer = null;
        }
    }

    const queryKey: ComputedRef<readonly unknown[]> = computed(() => [
        ...(options.queryKey ?? ['paginated-list']),
        'paginated',
        { page: page.value, pageSize: defaultPageSize, ...(options.filters?.() ?? {}), version: filterVersion.value },
    ]);

    const query = useQuery({
        queryKey,
        queryFn: async ({ signal }) => {
            options.onBeforeLoad?.();
            return options.fetcher(page.value, defaultPageSize, signal);
        },
        enabled: options.autoLoad !== false,
        placeholderData: keepPreviousData,
    });

    const data = computed(() => (query.isError.value ? undefined : query.data.value));

    const items = computed<TItem[]>(() => data.value?.items ?? []);
    const meta = computed<TMeta | null>(() => (data.value?.meta ?? null) as TMeta | null);
    const pagination = computed<PaginationState>(() => {
        const resolvedPageSize = data.value?.pageSize ?? defaultPageSize;
        const resolvedTotal = data.value?.total ?? 0;
        return {
            page: data.value?.page ?? page.value,
            pageSize: resolvedPageSize,
            total: resolvedTotal,
            totalPages: data.value?.totalPages ?? Math.max(1, Math.ceil(resolvedTotal / resolvedPageSize)),
        };
    });
    const loading = computed(() => (options.autoLoad !== false ? query.isPending.value && !query.data.value : false));
    /** 可写的加载错误：页面动作（删除/退款等）也会复用同一错误横幅，赋值可原地清空或覆盖 */
    const loadError = ref('');
    watch(
        () => query.error.value,
        (err) => {
            loadError.value = err ? extractApiError(err, options.fallbackError()) : '';
        },
        { immediate: true },
    );
    const fetching = query.isFetching;

    async function load(targetPage = page.value) {
        page.value = Math.max(1, targetPage);
        await query.refetch();
    }

    /** 切换筛选条件后回到第一页，并取消尚未触发的搜索防抖 */
    function applyFilter() {
        cancelPendingSearch();
        page.value = 1;
        filterVersion.value += 1;
    }

    /** 关键字输入防抖：延迟后回到第一页并触发新请求 */
    function scheduleSearch() {
        cancelPendingSearch();
        searchTimer = setTimeout(() => {
            searchTimer = null;
            page.value = 1;
            filterVersion.value += 1;
        }, debounceMs);
    }

    onBeforeUnmount(cancelPendingSearch);

    return {
        items: items as unknown as Ref<TItem[]>,
        meta: meta as unknown as Ref<TMeta | null>,
        pagination,
        loading,
        fetching,
        loadError,
        load,
        applyFilter,
        scheduleSearch,
        cancelPendingSearch,
        query,
    };
}
