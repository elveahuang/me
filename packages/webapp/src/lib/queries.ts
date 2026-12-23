import type {
    AgentDetail,
    AgentSummary,
    AttachmentsResponse,
    BulletinListResponse,
    ConversationSummary,
    MeResponse,
    MembershipStatus,
    NotificationsResponse,
    OrdersResponse,
    PlansResponse,
} from '@commons/contract';
import { isBulletinActive } from '@commons/contract';
import { queryKeys, type AttachmentsQueryParams, type NotificationsQueryParams } from '@commons/query';
import { queryOptions } from '@tanstack/vue-query';
import { $fetch } from './http';

export const agentsListQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.agents.list(),
        queryFn: async ({ signal }) => (await $fetch<AgentSummary[]>('/api/agents', { signal })) ?? [],
        enabled,
    });

export const agentDetailQueryOptions = (agentId: string, enabled = true) =>
    queryOptions({
        queryKey: queryKeys.agents.detail(agentId),
        queryFn: ({ signal }) => $fetch<AgentDetail>(`/api/agents/${encodeURIComponent(agentId)}`, { signal }),
        enabled: Boolean(agentId) && enabled,
    });

export const conversationsListQueryOptions = (agentId?: string, enabled = true) =>
    queryOptions({
        queryKey: queryKeys.conversations.list(agentId),
        queryFn: async ({ signal }) => {
            const path = agentId ? `/api/conversations?agentId=${encodeURIComponent(agentId)}` : '/api/conversations';
            return (await $fetch<ConversationSummary[]>(path, { signal })) ?? [];
        },
        enabled,
    });

export const unreadCountQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.notifications.unreadCount(),
        queryFn: async ({ signal }) => {
            const res = await $fetch<{ unread: number }>('/api/notifications/unread', { signal });
            return Number(res.unread ?? 0);
        },
        enabled,
        refetchInterval: 60_000,
        refetchIntervalInBackground: false,
    });

/** Web 端公告横幅查询：过滤掉已过期的记录（服务端已过滤，这里兜底） */
export const bulletinsQueryOptions = (position: 'home' | 'chat' | 'global') =>
    queryOptions({
        queryKey: queryKeys.bulletins.byPosition(position),
        queryFn: async ({ signal }) => {
            const res = await $fetch<BulletinListResponse>('/api/bulletins', { query: { position }, signal });
            return (res.bulletins ?? []).filter((item) => isBulletinActive(item));
        },
        staleTime: 60_000,
    });

export const notificationsListQueryOptions = (params: NotificationsQueryParams, enabled = true) =>
    queryOptions({
        queryKey: queryKeys.notifications.list(params),
        queryFn: ({ signal }) => {
            const search = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
            if (params.onlyUnread) search.set('unread', '1');
            if (params.type && params.type !== 'all') search.set('type', params.type);
            return $fetch<NotificationsResponse>(`/api/notifications?${search.toString()}`, { signal });
        },
        enabled,
    });

export const attachmentsListQueryOptions = (params: AttachmentsQueryParams, enabled = true) =>
    queryOptions({
        queryKey: queryKeys.attachments.list(params),
        queryFn: ({ signal }) => {
            const search = new URLSearchParams({ page: String(params.page ?? 1), pageSize: String(params.pageSize ?? 12) });
            if (params.category) search.set('category', params.category);
            if (params.keyword?.trim()) search.set('keyword', params.keyword.trim());
            return $fetch<AttachmentsResponse>(`/api/attachments?${search.toString()}`, { signal });
        },
        enabled,
    });

export const attachmentPickerQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.attachments.picker(),
        queryFn: async ({ signal }) => {
            const res = await $fetch<AttachmentsResponse>('/api/attachments?pageSize=25', { signal });
            return res.attachments ?? [];
        },
        enabled,
    });

export const wechatStatusQueryOptions = () =>
    queryOptions({
        queryKey: queryKeys.wechatStatus('web'),
        queryFn: async (): Promise<{ enabled: boolean }> => {
            try {
                return await $fetch<{ enabled: boolean }>('/api/auth/wechat/status');
            } catch {
                return { enabled: false };
            }
        },
        staleTime: 5 * 60_000,
    });

export const meQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: queryKeys.me(),
        queryFn: ({ signal }) => $fetch<MeResponse>('/api/me', { signal }),
        enabled,
    });

export const ordersQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: ['billing', 'orders'] as const,
        queryFn: ({ signal }) => $fetch<OrdersResponse>('/api/billing/orders', { signal }),
        enabled,
    });

export const membershipQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: ['billing', 'membership'] as const,
        queryFn: ({ signal }) => $fetch<MembershipStatus>('/api/billing/membership', { signal }),
        enabled,
    });

export const plansQueryOptions = (enabled = true) =>
    queryOptions({
        queryKey: ['plans'] as const,
        queryFn: ({ signal }) => $fetch<PlansResponse>('/api/plans', { signal }),
        enabled,
    });
