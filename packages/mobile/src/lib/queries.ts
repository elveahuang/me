import type {
    AgentSummary,
    AttachmentsResponse,
    MeResponse,
    MembershipStatus,
    NewsDetailResponse,
    NewsListResponse,
    NotificationsResponse,
    OrdersResponse,
    PlansResponse,
} from '@commons/contract';
import { queryKeys, type AttachmentsQueryParams, type NotificationsQueryParams } from '@commons/query';
import { queryOptions } from '@tanstack/vue-query';
import { api } from '../api/client';

/**
 * Mobile 端查询工厂：与 Web 端共用 @commons/query 的 queryKeys 与默认策略，
 * 所有 queryFn 都把 AbortSignal 透传给 api()，保证切换筛选/离开页面时旧请求可被取消。
 */

export const agentsListQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.agents.list(),
        queryFn: async ({ signal }) => (await api<AgentSummary[]>('/api/agents', { signal })) ?? [],
        enabled,
    });

export const unreadCountQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.notifications.unreadCount(),
        queryFn: async ({ signal }) => {
            const res = await api<{ unread: number }>('/api/notifications/unread', { signal });
            return Number(res.unread ?? 0);
        },
        enabled,
        refetchInterval: 60_000,
        refetchIntervalInBackground: false,
    });

export const notificationsListQueryOptions = (params: NotificationsQueryParams, enabled = true) =>
    queryOptions({
        queryKey: queryKeys.notifications.list(params),
        queryFn: ({ signal }) => {
            const search = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
            if (params.onlyUnread) search.set('unread', '1');
            if (params.type && params.type !== 'all') search.set('type', params.type);
            return api<NotificationsResponse>(`/api/notifications?${search.toString()}`, { signal });
        },
        enabled,
    });

export const attachmentsListQueryOptions = (params: AttachmentsQueryParams, enabled = true) =>
    queryOptions({
        queryKey: queryKeys.attachments.list(params),
        queryFn: ({ signal }) => {
            const search = new URLSearchParams({ page: String(params.page ?? 1), pageSize: String(params.pageSize ?? 10) });
            if (params.category) search.set('category', params.category);
            if (params.keyword?.trim()) search.set('keyword', params.keyword.trim());
            return api<AttachmentsResponse>(`/api/attachments?${search.toString()}`, { signal });
        },
        enabled,
    });

export const newsListQueryOptions = (params: { page?: number; pageSize?: number; category?: string; keyword?: string } = {}, enabled = true) =>
    queryOptions({
        queryKey: queryKeys.news.list(params),
        queryFn: ({ signal }) => {
            const search = new URLSearchParams({ page: String(params.page ?? 1), pageSize: String(params.pageSize ?? 10) });
            if (params.category) search.set('category', params.category);
            if (params.keyword?.trim()) search.set('keyword', params.keyword.trim());
            return api<NewsListResponse>(`/api/news?${search.toString()}`, { signal });
        },
        enabled,
    });

export const newsDetailQueryOptions = (id: string, enabled = true) =>
    queryOptions({
        queryKey: queryKeys.news.detail(id),
        queryFn: ({ signal }) => api<NewsDetailResponse>(`/api/news/${encodeURIComponent(id)}`, { signal }),
        enabled: Boolean(id) && enabled,
    });

export const membershipQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.billing.membership(),
        queryFn: ({ signal }) => api<MembershipStatus>('/api/billing/membership', { signal }),
        enabled,
    });

export const plansQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.plans.list(),
        queryFn: ({ signal }) => api<PlansResponse>('/api/plans', { signal }),
        enabled,
    });

export const ordersQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.billing.orders(),
        queryFn: ({ signal }) => api<OrdersResponse>('/api/billing/orders', { signal }),
        enabled,
    });

export const meQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.me(),
        queryFn: ({ signal }) => api<MeResponse>('/api/me', { signal }),
        enabled,
    });
