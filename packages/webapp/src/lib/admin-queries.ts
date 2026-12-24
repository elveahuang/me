import type { BulletinListResponse } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { queryOptions } from '@tanstack/vue-query';
import { $fetch } from '~/lib/http';
import type {
    AdminAgentItem,
    AdminAttachmentRow,
    AdminConversationDetail,
    AdminConversationRow,
    AdminKbDocItem,
    AdminKbItem,
    AdminMcpItem,
    AdminNewsRow,
    AdminNotificationRow,
    AdminOrdersResponse,
    AdminPlan,
    AdminProviderItem,
    AdminSkillItem,
    AdminToolItem,
    AdminUsersResponse,
} from '~/types/admin';

export interface AdminBasicSettings {
    siteTitle: string;
    defaultLocale: string;
    themeMode: string;
    themeBrand: string;
}

export interface AdminRecentUser {
    id: string;
    name: string;
    email: string;
    role: string;
    createdAt: string;
}

export interface AdminRecentConv {
    id: string;
    title: string;
    agentName: string;
    agentEmoji: string | null;
    updatedAt: string;
}

export interface AdminModelUsage {
    model: string;
    conversations: number;
}

export interface AdminStatsData {
    users: number;
    agents: number;
    conversations: number;
    skills: number;
    tools: number;
    providers: number;
    mcpServers: number;
    knowledgeBases: number;
    plans: number;
    orders: number;
    messages: number;
    activeConversations24h: number;
    recentUsers: AdminRecentUser[];
    recentConversations: AdminRecentConv[];
    modelUsage: AdminModelUsage[];
}

export interface AdminStorageConfigItem {
    id: string;
    name: string;
    provider: string;
    endpoint: string;
    region: string;
    bucket: string;
    accessKeyIdPreview: string;
    hasCredentials: boolean;
    forcePathStyle: boolean;
    publicBaseUrl: string;
    prefix: string;
    maxFileSizeMb: number;
    allowedMimeTypes: string[];
    enabled: boolean;
    isDefault: boolean;
    createdAt: string;
    attachmentCount?: number;
    attachmentBytes?: number;
}

/** Web 管理端 getter 查询工厂：所有只读 GET 接口在此收口，写操作在页面走 useMutation */
export const adminQueries = {
    users: (params: { page: number; pageSize: number; role: string; keyword: string }) =>
        queryOptions({
            queryKey: queryKeys.admin.users.list({ page: params.page, pageSize: params.pageSize, role: params.role, keyword: params.keyword }),
            queryFn: ({ signal }) => {
                const q = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
                if (params.role) q.set('role', params.role);
                if (params.keyword) q.set('keyword', params.keyword);
                return $fetch<AdminUsersResponse>(`/api/admin/users?${q.toString()}`, { signal });
            },
        }),
    orders: (params: { page: number; pageSize: number; status: string; keyword: string; dateFrom: string; dateTo: string }) =>
        queryOptions({
            queryKey: queryKeys.admin.orders.list(params),
            queryFn: ({ signal }) => {
                const q = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
                if (params.status) q.set('status', params.status);
                if (params.keyword) q.set('keyword', params.keyword);
                if (params.dateFrom) q.set('dateFrom', params.dateFrom);
                if (params.dateTo) q.set('dateTo', params.dateTo);
                return $fetch<AdminOrdersResponse>(`/api/admin/orders?${q.toString()}`, { signal });
            },
        }),
    attachments: (params: { page: number; pageSize: number; keyword: string }) =>
        queryOptions({
            queryKey: queryKeys.admin.attachments.list(params),
            queryFn: ({ signal }) => {
                const q = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
                if (params.keyword) q.set('keyword', params.keyword);
                return $fetch<{ items: AdminAttachmentRow[]; total: number; totalBytes: number }>(`/api/admin/attachments?${q.toString()}`, { signal });
            },
        }),
    news: (params: { page: number; pageSize: number; status: string; keyword: string }) =>
        queryOptions({
            queryKey: queryKeys.admin.news.list(params),
            queryFn: ({ signal }) => {
                const q = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
                if (params.status) q.set('status', params.status);
                if (params.keyword) q.set('keyword', params.keyword);
                return $fetch<{ items: AdminNewsRow[]; total: number }>(`/api/admin/news?${q.toString()}`, { signal });
            },
        }),
    notifications: (params: { page: number; pageSize: number; audience: string }) =>
        queryOptions({
            queryKey: queryKeys.admin.notifications.list(params),
            queryFn: ({ signal }) => {
                const q = new URLSearchParams({ page: String(params.page), pageSize: String(params.pageSize) });
                if (params.audience) q.set('audience', params.audience);
                return $fetch<{ items: AdminNotificationRow[]; total: number }>(`/api/admin/notifications?${q.toString()}`, { signal });
            },
        }),
    agentsList: () =>
        queryOptions({
            queryKey: queryKeys.admin.agents.list(),
            queryFn: ({ signal }) => $fetch<AdminAgentItem[]>('/api/admin/agents', { signal }),
        }),
    skillsList: () =>
        queryOptions({
            queryKey: queryKeys.admin.skills.list(),
            queryFn: ({ signal }) => $fetch<AdminSkillItem[]>('/api/admin/skills', { signal }),
        }),
    toolsList: () =>
        queryOptions({
            queryKey: queryKeys.admin.tools.list(),
            queryFn: ({ signal }) => $fetch<AdminToolItem[]>('/api/admin/tools', { signal }),
        }),
    mcpList: () =>
        queryOptions({
            queryKey: queryKeys.admin.mcpServers.list(),
            queryFn: ({ signal }) => $fetch<AdminMcpItem[]>('/api/admin/mcp-servers', { signal }),
        }),
    providersList: () =>
        queryOptions({
            queryKey: queryKeys.admin.providers.list(),
            queryFn: ({ signal }) => $fetch<AdminProviderItem[]>('/api/admin/providers', { signal }),
        }),
    bulletinsList: () =>
        queryOptions({
            queryKey: queryKeys.admin.bulletins.list(),
            queryFn: ({ signal }) => $fetch<BulletinListResponse>('/api/admin/bulletins', { signal }),
        }),
    plansList: () =>
        queryOptions({
            queryKey: queryKeys.admin.plans.list(),
            queryFn: ({ signal }) => $fetch<AdminPlan[]>('/api/admin/plans', { signal }),
        }),
    conversationsList: () =>
        queryOptions({
            queryKey: queryKeys.admin.conversations.list(),
            queryFn: ({ signal }) => $fetch<{ conversations: AdminConversationRow[]; total: number; limit: number }>('/api/admin/conversations', { signal }),
        }),
    conversationDetail: (id: string) =>
        queryOptions({
            queryKey: queryKeys.admin.conversations.detail(id),
            queryFn: ({ signal }) => $fetch<AdminConversationDetail>(`/api/admin/conversations/${encodeURIComponent(id)}`, { signal }),
            enabled: Boolean(id),
        }),
    knowledgeBasesList: () =>
        queryOptions({
            queryKey: queryKeys.admin.knowledgeBases.list(),
            queryFn: ({ signal }) => $fetch<AdminKbItem[]>('/api/admin/knowledge-bases', { signal }),
        }),
    knowledgeBaseDocs: (kbId: string) =>
        queryOptions({
            queryKey: queryKeys.admin.knowledgeBases.documents(kbId),
            queryFn: ({ signal }) => $fetch<AdminKbDocItem[]>(`/api/admin/knowledge-bases/${encodeURIComponent(kbId)}/documents`, { signal }),
            enabled: Boolean(kbId),
        }),
    stats: () =>
        queryOptions({
            queryKey: queryKeys.admin.stats(),
            queryFn: ({ signal }) => $fetch<AdminStatsData>('/api/admin/stats', { signal }),
            staleTime: 15_000,
        }),
    systemSettings: () =>
        queryOptions({
            queryKey: queryKeys.admin.systemSettings(),
            queryFn: ({ signal }) => $fetch<AdminBasicSettings>('/api/admin/system-settings', { signal }),
        }),
    storageList: () =>
        queryOptions({
            queryKey: queryKeys.admin.storage.list(),
            queryFn: ({ signal }) => $fetch<AdminStorageConfigItem[]>('/api/admin/storage', { signal }),
        }),
    targetUsers: (keyword: string) =>
        queryOptions({
            queryKey: queryKeys.admin.targetUsers(keyword),
            queryFn: ({ signal }) => {
                const q = new URLSearchParams();
                if (keyword.trim()) q.set('keyword', keyword.trim());
                q.set('limit', '20');
                return $fetch<{ users: { id: string; name: string; email: string; role: string }[] }>(`/api/admin/target-users?${q.toString()}`, { signal });
            },
            enabled: Boolean(keyword.trim()),
        }),
};
