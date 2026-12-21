import type { NotificationRecord, Plan } from '@commons/contract';

/** 管理端列表与表单共用 DTO 类型（统一出口，避免跨页面重复定义同名接口） */

export type AdminPlan = Plan;

export interface AdminUser {
    id: string;
    name: string;
    email: string;
    role: string;
    banned: boolean | null;
    createdAt: string;
}

export interface AdminUsersStats {
    total: number;
    adminCount: number;
    bannedCount: number;
}

export interface AdminUsersResponse {
    users: AdminUser[];
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    stats: AdminUsersStats;
}

export interface TargetUser {
    id: string;
    name: string;
    email: string;
    role: string;
}

export interface AdminOrderRow {
    id: string;
    orderNo: string;
    userEmail: string | null;
    planCode: string;
    period: string;
    amountCents: number;
    status: string;
    provider: string;
    providerTradeNo: string | null;
    paidAt: string | null;
    refundNo?: string | null;
    refundReason?: string | null;
    refundedAt?: string | null;
    createdAt: string;
}

/** 与 GET /api/admin/orders 的 stats 字段一一对应，营收/笔数由服务端 SQL 聚合 */
export interface AdminOrderStats {
    total: number;
    paidCount: number;
    pendingCount: number;
    closedCount: number;
    refundedCount: number;
    paidAmountCents: number;
}

export interface AdminOrdersResponse {
    orders: AdminOrderRow[];
    page: number;
    pageSize: number;
    total: number;
    totalPages: number;
    stats: AdminOrderStats;
}

export interface AdminAttachmentRow {
    id: string;
    filename: string;
    mimeType: string;
    size: number;
    category: string;
    createdAt: string;
    userName: string;
    userEmail: string;
    storageName: string;
    objectKey: string;
}

export interface AdminNewsRow {
    id: string;
    title: string;
    summary: string;
    content: string;
    coverImage: string;
    category: string;
    tags: string[];
    status: string;
    pinned: boolean;
    viewCount: number;
    publishedAt: string | null;
    createdAt: string;
}

export interface AdminNotificationRow extends Omit<NotificationRecord, 'read' | 'readAt'> {
    readCount: number;
    /** 广播为当前用户总数，定向为实际收件人数 */
    targetCount: number;
    /** 分母口径：all-users=全员广播，selected=定向推送 */
    audienceBase?: 'all-users' | 'selected';
}

export interface AdminSkillItem {
    id: string;
    name: string;
    description: string;
    instructions: string;
    enabled: boolean;
}

export interface AdminToolItem {
    id: string;
    name: string;
    description: string;
    type: string;
    config: Record<string, unknown>;
    enabled: boolean;
}

export interface AdminProviderItem {
    id: string;
    name: string;
    baseUrl: string;
    apiKey: string;
    models: string[];
    enabled: boolean;
    isDefault: boolean;
}

export interface AdminMcpItem {
    id: string;
    name: string;
    url: string;
    transport: string;
    headers: Record<string, string>;
    enabled: boolean;
}

export interface AdminMcpTool {
    name: string;
    originalName: string;
    description: string;
}

export interface AdminKbItem {
    id: string;
    name: string;
    description: string;
    embeddingModel: string;
    providerName?: string | null;
    documentCount: number;
    chunkCount: number;
}

export interface AdminKbDocItem {
    id: string;
    title: string;
    chunkCount: number;
    status?: string;
    createdAt: string;
}

export interface AdminKbHitItem {
    score: number;
    content: string;
}

export interface AdminAgentItem {
    id: string;
    name: string;
    emoji: string | null;
    avatar: string | null;
    description: string;
    systemPrompt: string;
    model: string;
    providerId: string | null;
    selfConfig: boolean;
    enabled: boolean;
    temperature?: number | null;
    maxTokens?: number | null;
    maxSteps?: number | null;
    skillIds: string[];
    skills: Pick<AdminSkillItem, 'id' | 'name'>[];
    toolIds: string[];
    tools: Pick<AdminToolItem, 'id' | 'name' | 'type'>[];
    kbIds: string[];
    mcpIds: string[];
    provider?: Pick<AdminProviderItem, 'id' | 'name' | 'models'> | null;
    knowledgeBases?: Pick<AdminKbItem, 'id' | 'name'>[];
    mcpServers?: Pick<AdminMcpItem, 'id' | 'name'>[];
}

export interface AdminConversationRow {
    id: string;
    title: string;
    userId: string;
    userName: string;
    userEmail: string;
    agentName: string;
    updatedAt: string;
}

export interface AdminConversationMessageRow {
    id: string;
    role: string;
    parts: { type: string; content?: string; source?: { value?: string }; metadata?: { filename?: string }; name?: string; output?: unknown }[];
}

export interface AdminConversationDetail {
    conversation: AdminConversationRow;
    messages: AdminConversationMessageRow[];
}
