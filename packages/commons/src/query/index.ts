// ============================================================
// TanStack Query 共享配置与 Query Key 工厂（Web / Mobile 共用，零运行时依赖）
// ============================================================

export interface AttachmentsQueryParams {
    page?: number;
    pageSize?: number;
    category?: string;
    keyword?: string;
}

export interface NotificationsQueryParams {
    page: number;
    pageSize: number;
    onlyUnread?: boolean;
    type?: string;
}

export interface AdminUsersQueryParams {
    page?: number;
    pageSize?: number;
    role?: string;
    keyword?: string;
}

export interface AdminAttachmentsQueryParams {
    page?: number;
    pageSize?: number;
    keyword?: string;
}

export interface AdminNotificationsQueryParams {
    page?: number;
    pageSize?: number;
    audience?: string;
}

/** 从业务错误对象读取 HTTP 状态码（兼容 Web $fetch 与 Mobile api()） */
function readHttpStatus(error: unknown): number | undefined {
    if (!error || typeof error !== 'object') return undefined;
    const raw = error as { status?: unknown; statusCode?: unknown };
    if (typeof raw.status === 'number') return raw.status;
    if (typeof raw.statusCode === 'number') return raw.statusCode;
    return undefined;
}

/**
 * 统一的查询重试判定：
 * - 取消请求（AbortError）绝不重试；
 * - 4xx 客户端错误（鉴权失效、权限不足、参数错误、不存在、限流等）不重试；
 * - 网络异常与 5xx 最多自动重试 1 次。
 */
export function shouldRetryQueryError(failureCount: number, error: unknown): boolean {
    if (error instanceof Error && error.name === 'AbortError') return false;
    const status = readHttpStatus(error);
    if (typeof status === 'number' && status >= 400 && status < 500) return false;
    return failureCount < 1;
}

/** Web 与 Mobile 共用的 QueryClient 默认策略 */
export const DEFAULT_QUERY_CLIENT_OPTIONS = {
    defaultOptions: {
        queries: {
            staleTime: 30_000,
            gcTime: 5 * 60_000,
            refetchOnWindowFocus: false,
            retry: shouldRetryQueryError,
        },
        mutations: {
            retry: false,
        },
    },
};

/**
 * 构造分页查询键：始终以业务 queryKey 前缀开头，
 * 保证 invalidateQueries({ queryKey: all }) 能命中该域下所有分页与筛选组合。
 */
export function buildPaginatedQueryKey(prefix: readonly unknown[], page: number, pageSize: number, filters?: Record<string, unknown>): readonly unknown[] {
    return [...prefix, 'paginated', { page, pageSize, ...(filters ?? {}) }];
}

/** 统一的层次化 Query Key 工厂，确保跨组件与跨端缓存失效口径一致 */
export const queryKeys = {
    me: () => ['me'] as const,
    wechatStatus: (client: 'web' | 'mobile') => ['auth', 'wechat-status', client] as const,
    agents: {
        all: ['agents'] as const,
        list: () => ['agents', 'list'] as const,
        detail: (id: string) => ['agents', 'detail', id] as const,
    },
    conversations: {
        all: ['conversations'] as const,
        list: (agentId?: string) => ['conversations', 'list', agentId ?? 'all'] as const,
        detail: (id: string) => ['conversations', 'detail', id] as const,
    },
    attachments: {
        all: ['attachments'] as const,
        list: (params: AttachmentsQueryParams) =>
            [
                'attachments',
                'list',
                {
                    page: params.page ?? 1,
                    pageSize: params.pageSize ?? 12,
                    category: params.category ?? '',
                    keyword: params.keyword ?? '',
                },
            ] as const,
        picker: () => ['attachments', 'picker'] as const,
        url: (id: string) => ['attachments', 'url', id] as const,
    },
    bulletins: {
        all: ['bulletins'] as const,
        byPosition: (position: 'home' | 'chat' | 'global') => ['bulletins', position] as const,
    },
    notifications: {
        all: ['notifications'] as const,
        list: (params: NotificationsQueryParams) =>
            [
                'notifications',
                'list',
                {
                    page: params.page,
                    pageSize: params.pageSize,
                    onlyUnread: Boolean(params.onlyUnread),
                    type: params.type ?? '',
                },
            ] as const,
        unreadCount: () => ['notifications', 'unread'] as const,
    },
    admin: {
        all: ['admin'] as const,
        stats: () => ['admin', 'stats'] as const,
        users: {
            all: ['admin', 'users'] as const,
            list: (params: AdminUsersQueryParams) =>
                [
                    'admin',
                    'users',
                    'list',
                    {
                        page: params.page ?? 1,
                        pageSize: params.pageSize ?? 20,
                        role: params.role ?? '',
                        keyword: params.keyword ?? '',
                    },
                ] as const,
        },
        agents: {
            all: ['admin', 'agents'] as const,
            list: () => ['admin', 'agents', 'list'] as const,
        },
        skills: {
            all: ['admin', 'skills'] as const,
            list: () => ['admin', 'skills', 'list'] as const,
        },
        tools: {
            all: ['admin', 'tools'] as const,
            list: () => ['admin', 'tools', 'list'] as const,
        },
        mcpServers: {
            all: ['admin', 'mcp-servers'] as const,
            list: () => ['admin', 'mcp-servers', 'list'] as const,
        },
        providers: {
            all: ['admin', 'providers'] as const,
            list: () => ['admin', 'providers', 'list'] as const,
        },
        conversations: {
            all: ['admin', 'conversations'] as const,
            list: () => ['admin', 'conversations', 'list'] as const,
            detail: (id: string) => ['admin', 'conversations', 'detail', id] as const,
        },
        attachments: {
            all: ['admin', 'attachments'] as const,
            list: (params: AdminAttachmentsQueryParams) =>
                [
                    'admin',
                    'attachments',
                    'list',
                    {
                        page: params.page ?? 1,
                        pageSize: params.pageSize ?? 10,
                        keyword: params.keyword ?? '',
                    },
                ] as const,
        },
        bulletins: {
            all: ['admin', 'bulletins'] as const,
            list: () => ['admin', 'bulletins', 'list'] as const,
        },
        notifications: {
            all: ['admin', 'notifications'] as const,
            list: (params: AdminNotificationsQueryParams) =>
                [
                    'admin',
                    'notifications',
                    'list',
                    {
                        page: params.page ?? 1,
                        pageSize: params.pageSize ?? 10,
                        audience: params.audience ?? '',
                    },
                ] as const,
        },
        news: {
            all: ['admin', 'news'] as const,
            list: () => ['admin', 'news', 'list'] as const,
        },
        plans: {
            all: ['admin', 'plans'] as const,
            list: () => ['admin', 'plans', 'list'] as const,
        },
        orders: {
            all: ['admin', 'orders'] as const,
            list: () => ['admin', 'orders', 'list'] as const,
        },
        knowledgeBases: {
            all: ['admin', 'knowledge-bases'] as const,
            list: () => ['admin', 'knowledge-bases', 'list'] as const,
        },
        storage: {
            all: ['admin', 'storage'] as const,
            list: () => ['admin', 'storage', 'list'] as const,
        },
        targetUsers: (keyword: string) => ['admin', 'target-users', keyword.trim()] as const,
        systemSettings: () => ['admin', 'system-settings'] as const,
    },
} as const;
