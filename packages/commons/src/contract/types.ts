import type { MembershipStatus } from './billing';

// ============================================================
// 会话与用户
// ============================================================

export type UserRole = 'admin' | 'editor' | 'user';

export interface SessionUser {
    id: string;
    name: string;
    email: string;
    emailVerified?: boolean;
    image?: string | null;
    role: UserRole | string;
    banned?: boolean | null;
}

export interface MeResponse {
    user: SessionUser;
    stats: {
        totalConversations: number;
    };
    membership: MembershipStatus;
}

// ============================================================
// 健康检查（GET /api/health）
// ============================================================

export type HealthStatus = 'healthy' | 'degraded' | 'unhealthy';
export type HealthCheckStatus = 'up' | 'down' | 'degraded' | 'not_configured';

export interface HealthResponse {
    /** unhealthy 必为 HTTP 503；存活（DB 可用）时 HTTP 200，模型未配置为 degraded。 */
    status: HealthStatus;
    ready: boolean;
    timestamp: string;
    totalLatencyMs: number;
    checks: Record<string, { status: HealthCheckStatus }>;
}

/** 健康检查响应契约校验：调用方（测试/探针）与服务端共用同一判定。 */
export function isHealthStatusConsistent(res: { status: number; body: Pick<HealthResponse, 'status' | 'ready' | 'checks'> }): boolean {
    const dbUp = res.body.checks.database?.status === 'up';
    const modelUp = res.body.checks.modelProvider?.status === 'up';
    const expectedStatus: HealthStatus = !dbUp ? 'unhealthy' : modelUp ? 'healthy' : 'degraded';
    return res.body.status === expectedStatus && res.body.ready === (dbUp && modelUp) && res.status === (dbUp ? 200 : 503);
}

// ============================================================
// 智能体与 Generative UI 组件目录
// ============================================================

/** Generative UI（json-render）合法组件名清单：服务端 catalog 与 Web/Mobile Vue 渲染表共享同一事实来源 */
export const JSON_UI_COMPONENT_NAMES = ['Card', 'Stat', 'Badge', 'Alert'] as const;
export type JsonUiComponentName = (typeof JSON_UI_COMPONENT_NAMES)[number];

export interface AgentSkillRef {
    id: string;
    name: string;
    description?: string;
}

export interface AgentToolRef {
    id: string;
    name: string;
    type: string;
    description?: string;
}

/** GET /api/agents 列表项 */
export interface AgentSummary {
    id: string;
    name: string;
    emoji: string | null;
    avatar: string | null;
    description: string;
    skills: AgentSkillRef[];
}

/** GET /api/agents/:id */
export interface AgentDetail extends AgentSummary {
    model: string;
    providerId: string | null;
    temperature: number | null;
    maxTokens: number | null;
    maxSteps: number;
    selfConfig: boolean;
    tools: AgentToolRef[];
    knowledgeBases?: { id: string; name: string }[];
    mcpServers?: { id: string; name: string }[];
}

/**
 * 智能体广场分类（Web / Mobile 共用）。
 * 收藏（favorites）依赖本地存储由调用方过滤；这里只维护语义关键词分类，
 * 避免两端各自硬编码正则导致同一智能体在不同端落到不同分类。
 */
const AGENT_CATEGORY_PATTERNS: Record<'writing' | 'coding' | 'productivity', RegExp> = {
    writing: /写作|文案|翻译|创作|write|copy/i,
    coding: /代码|编程|开发|code|dev|python|sql/i,
    productivity: /效率|总结|分析|助理|tool|plan/i,
};

export function matchesAgentCategory(agent: Pick<AgentSummary, 'name' | 'description'>, category: string): boolean {
    if (!category || category === 'all' || category === 'favorites') return true;
    const pattern = AGENT_CATEGORY_PATTERNS[category as keyof typeof AGENT_CATEGORY_PATTERNS];
    if (!pattern) return true;
    return pattern.test(`${agent.name}${agent.description ?? ''}`);
}

// ============================================================
// 会话与消息（AI SDK UIMessage / UI Message Stream 协议）
// ============================================================

export interface ConversationSummary {
    id: string;
    title: string;
    agentId: string;
    agentName: string;
    updatedAt: string;
}

/** 文本 part：AI SDK TextUIPart */
export interface ChatTextPart {
    type: 'text';
    text: string;
    state?: string;
}

/** 思考过程 part：AI SDK ReasoningUIPart */
export interface ChatReasoningPart {
    type: 'reasoning';
    id?: string;
    text: string;
    state?: string;
}

/** 附件元数据：保留原文件名与附件 id，供渲染下载/预览与历史附件归属校验 */
export interface ChatFileMetadata {
    filename?: string;
    attachmentId?: string;
    [key: string]: unknown;
}

/** 媒体/附件 part：AI SDK FileUIPart（url 为站内路径、http(s) 或 data URL） */
export interface ChatFilePart {
    type: 'file';
    mediaType: string;
    url: string;
    filename?: string;
    metadata?: ChatFileMetadata;
}

/** 工具 part：AI SDK DynamicToolUIPart（type = 'dynamic-tool'）或静态 ToolUIPart（type = `tool-${name}`） */
export interface ChatToolPart {
    type: string;
    toolCallId: string;
    toolName?: string;
    state: string;
    input?: unknown;
    output?: unknown;
    errorText?: string;
    title?: string;
    providerExecuted?: boolean;
    preliminary?: boolean;
    rawInput?: string;
    inputEncoding?: string;
    toolMetadata?: Record<string, unknown>;
    callProviderMetadata?: Record<string, unknown>;
    resultProviderMetadata?: Record<string, unknown>;
    approval?: Record<string, unknown>;
    [key: string]: unknown;
}

export type ChatKnownPart = ChatTextPart | ChatReasoningPart | ChatFilePart | ChatToolPart;

/** 兜底未知协议分片（保证 `type` 字段明确为 string，避免裸 `Record<string, unknown>` 污染属性读取） */
export interface ChatUnknownPart {
    type: string;
    [key: string]: unknown;
}

export type ChatPart = ChatKnownPart | ChatUnknownPart;

export interface ChatMessage {
    id: string;
    role: 'user' | 'assistant' | 'system';
    parts: ChatPart[];
    createdAt?: string;
    metadata?: Record<string, unknown>;
}

/** 提交给 AI SDK Chat 的发送载荷：完整 user message parts（文本 + 附件，保留附件 metadata） */
export type ChatSendInput = { parts: ChatPart[] };

// ============================================================
// 资讯新闻 / 宣传栏 / 消息通知
// ============================================================

export interface NewsSummary {
    id: string;
    title: string;
    summary: string;
    coverImage: string;
    category: string;
    tags: string[];
    pinned: boolean;
    viewCount: number;
    publishedAt: string | null;
    createdAt: string;
}

export interface NewsArticle extends NewsSummary {
    content: string;
}

export interface NewsListResponse {
    items: NewsSummary[];
    total: number;
    page: number;
    pageSize: number;
    /** 分类聚合，供筛选栏展示「分类名 (数量)」 */
    categories?: { value: string; count: number }[];
}

/** GET /api/news/:id 的响应：正文 + 相关推荐 + 本次是否计入浏览量 */
export interface NewsDetailResponse extends NewsArticle {
    related?: NewsSummary[];
    /** 浏览量按 (用户, 文章) 去重，false 表示该用户窗口内已读过，本次未计数 */
    viewCounted?: boolean;
}

export type BulletinPosition = 'home' | 'chat' | 'global';
export type BulletinLevel = 'info' | 'success' | 'warning' | 'danger';

export const BULLETIN_POSITIONS: { value: BulletinPosition; label: string; labelEn: string }[] = [
    { value: 'home', label: '首页', labelEn: 'Home' },
    { value: 'chat', label: '对话页', labelEn: 'Chat' },
    { value: 'global', label: '全站', labelEn: 'Global' },
];

export const BULLETIN_LEVELS: { value: BulletinLevel; label: string; labelEn: string }[] = [
    { value: 'info', label: '信息', labelEn: 'Info' },
    { value: 'success', label: '推荐', labelEn: 'Success' },
    { value: 'warning', label: '提醒', labelEn: 'Warning' },
    { value: 'danger', label: '重要', labelEn: 'Important' },
];

export interface BulletinRecord {
    id: string;
    title: string;
    content: string;
    imageUrl: string;
    linkUrl: string;
    linkText: string;
    position: BulletinPosition | string;
    level: BulletinLevel | string;
    enabled: boolean;
    sortOrder: number;
    startsAt: string | null;
    endsAt: string | null;
    createdAt: string;
}

/** 宣传栏列表的统一包装：`/api/bulletins`（按 position 过滤投放中的）与 `/api/admin/bulletins` 都返回该形状 */
export interface BulletinListResponse {
    bulletins: BulletinRecord[];
}

export type NotificationType = 'system' | 'announcement' | 'activity' | 'billing';
export type NotificationAudience = 'all' | 'users';

/** icon 是移动端通知列表用的展示图标；新增类型时同步补上，视图不再各写一份映射 */
export const NOTIFICATION_TYPES: { value: NotificationType; label: string; labelEn: string; icon: string }[] = [
    { value: 'system', label: '系统消息', labelEn: 'System', icon: '🔔' },
    { value: 'announcement', label: '平台公告', labelEn: 'Announcement', icon: '📢' },
    { value: 'activity', label: '活动通知', labelEn: 'Activity', icon: '🎁' },
    { value: 'billing', label: '账单提醒', labelEn: 'Billing', icon: '💳' },
];

export interface NotificationRecord {
    id: string;
    title: string;
    content: string;
    type: NotificationType | string;
    level: BulletinLevel | string;
    audience: NotificationAudience | string;
    linkUrl: string;
    createdAt: string;
    readAt: string | null;
    read: boolean;
}

export interface NotificationsResponse {
    items: NotificationRecord[];
    total: number;
    unread: number;
    page: number;
    pageSize: number;
}

/** 中英双语展示名的预置项形态（*_CATEGORIES / *_TYPES / *_LEVELS / *_POSITIONS / *_PRESETS 均符合） */
export interface PresetItem {
    label: string;
    labelEn: string;
}

/** 按当前语言取预置项的中/英文展示名 */
export function presetText(item: PresetItem, locale: string): string {
    return locale === 'en-US' ? item.labelEn : item.label;
}

/** 按 value 在预置表中查展示名并随语言取值；未命中时回显原值 */
export function presetLabelOf(entries: ({ value: string } & PresetItem)[], value: string, locale: string): string {
    const found = entries.find((item) => item.value === value);
    return found ? presetText(found, locale) : value;
}
