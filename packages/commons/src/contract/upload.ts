// ============================================================
// 附件上传契约与策略加载器（Web / Mobile 共用，零 DOM 依赖）
// ============================================================

export type AttachmentCategory = 'chat' | 'image' | 'document' | 'avatar' | 'other';

export const ATTACHMENT_CATEGORIES: { value: AttachmentCategory; label: string; labelEn: string }[] = [
    { value: 'chat', label: '会话附件', labelEn: 'Chat' },
    { value: 'image', label: '图片素材', labelEn: 'Image' },
    { value: 'document', label: '业务文档', labelEn: 'Document' },
    { value: 'avatar', label: '头像', labelEn: 'Avatar' },
    { value: 'other', label: '其他文件', labelEn: 'Other' },
];

export interface AttachmentRecord {
    id: string;
    filename: string;
    mimeType: string;
    size: number;
    category: AttachmentCategory | string;
    createdAt: string;
    /** 可直接访问的地址（公开桶为公共 URL，私有桶为限时预签名 URL） */
    url: string | null;
    /** 资源是否是图片，便于列表直接决定是否显示缩略图 */
    isImage: boolean;
}

export interface AttachmentsResponse {
    attachments: AttachmentRecord[];
    total: number;
    page?: number;
    pageSize?: number;
    /** 按用户全量统计（不随 category/keyword 筛选变化） */
    stats?: {
        totalCount: number;
        totalBytes: number;
        byCategory: { category: string; count: number; bytes: number }[];
    };
}

/** 单文件上传上限（MB）。无服务端配置时的兜底值，真实上限以 GET /api/attachments/upload-config 为准 */
export const ATTACHMENT_MAX_SIZE_MB = 20;

/** 客户端上传策略缓存有效期（5 分钟）：管理员修改默认存储上限/白名单后，客户端最迟 5 分钟自动感知 */
export const UPLOAD_CONFIG_TTL_MS = 5 * 60 * 1000;

/** 当前生效的上传策略（GET /api/attachments/upload-config） */
export interface UploadConfigResponse {
    /** 单文件上限（MB），来自默认存储配置 maxFileSizeMb */
    maxFileSizeMb: number;
    /** 服务端中转通道硬上限（MB），超过需走预签名直传 */
    relayMaxMb: number;
    /** 允许的 MIME 类型规则；空数组表示不限制 */
    allowedMimeTypes: string[];
}

export const DEFAULT_UPLOAD_CONFIG: UploadConfigResponse = {
    maxFileSizeMb: ATTACHMENT_MAX_SIZE_MB,
    relayMaxMb: ATTACHMENT_MAX_SIZE_MB,
    allowedMimeTypes: [],
};

/** 本地校验失败的原因代码。契约只给代码，文案由调用方按当前语言翻译 */
export type AttachmentFileIssue = 'nameRequired' | 'fileEmpty' | 'fileTooLarge' | 'mimeTypeNotAllowed';

/** 归一化服务端返回的上传策略，无效字段回退到 DEFAULT_UPLOAD_CONFIG */
export function normalizeUploadConfig(raw: Partial<UploadConfigResponse> | null | undefined): UploadConfigResponse {
    const maxFileSizeMb = Number(raw?.maxFileSizeMb);
    const relayMaxMb = Number(raw?.relayMaxMb);
    return {
        maxFileSizeMb: Number.isFinite(maxFileSizeMb) && maxFileSizeMb > 0 ? maxFileSizeMb : DEFAULT_UPLOAD_CONFIG.maxFileSizeMb,
        relayMaxMb: Number.isFinite(relayMaxMb) && relayMaxMb > 0 ? relayMaxMb : DEFAULT_UPLOAD_CONFIG.relayMaxMb,
        allowedMimeTypes: Array.isArray(raw?.allowedMimeTypes) ? raw.allowedMimeTypes.map((v) => String(v)).filter(Boolean) : [],
    };
}

/**
 * 构造带 TTL 与并发去重的上传策略加载器（Web / Mobile 共用）。
 * - 成功结果按 ttlMs（默认 5 分钟）缓存，过期后自动重拉；
 * - 并发调用复用同一在途 Promise；
 * - 请求失败返回 DEFAULT_UPLOAD_CONFIG 且不写入缓存，下次调用会自动重试。
 */
export function createUploadConfigLoader(
    fetcher: () => Promise<Partial<UploadConfigResponse> | null | undefined>,
    options: { ttlMs?: number; now?: () => number } = {},
) {
    const ttlMs = options.ttlMs ?? UPLOAD_CONFIG_TTL_MS;
    const now = options.now ?? (() => Date.now());
    let cached: { value: UploadConfigResponse; fetchedAt: number } | null = null;
    let inflight: Promise<UploadConfigResponse> | null = null;
    let generation = 0;

    return {
        fetch(force = false): Promise<UploadConfigResponse> {
            if (!force && cached && now() - cached.fetchedAt < ttlMs) {
                return Promise.resolve(cached.value);
            }
            if (!force && inflight) return inflight;
            const myGen = ++generation;
            const request = fetcher()
                .then((raw) => {
                    const normalized = normalizeUploadConfig(raw);
                    if (myGen === generation) cached = { value: normalized, fetchedAt: now() };
                    return normalized;
                })
                .catch(() => ({ ...DEFAULT_UPLOAD_CONFIG }))
                .finally(() => {
                    if (myGen === generation) inflight = null;
                });
            inflight = request;
            return request;
        },
        reset(): void {
            generation += 1;
            cached = null;
            inflight = null;
        },
    };
}

/**
 * MIME 白名单匹配（服务端 `isMimeAllowed` 与两端本地校验共用）：
 * - 空列表或包含整体通配符规则（任意类型）表示不限制；
 * - `image/*` 这类主类型通配规则按前缀匹配；
 * - 其余按完整类型精确匹配；规则与输入统一 trim + 小写，避免大小写差异造成前后端判定不一致。
 */
export function isAttachmentMimeAllowed(allowedMimeTypes: readonly string[] | null | undefined, mimeType: string): boolean {
    const rules = (allowedMimeTypes ?? []).map((rule) => String(rule).trim().toLowerCase()).filter(Boolean);
    if (!rules.length || rules.includes('*/*') || rules.includes('*')) return true;
    const normalized = mimeType.trim().toLowerCase();
    return rules.some((rule) => (rule.endsWith('/*') ? normalized.startsWith(rule.slice(0, -1)) : normalized === rule));
}

/** 上传前的本地校验：返回错误代码，通过返回 null（两端与服务端共用同一套规则） */
export function validateAttachmentFile(
    file: { name: string; size: number; type: string },
    maxSizeMb = ATTACHMENT_MAX_SIZE_MB,
    allowedMimeTypes: readonly string[] = [],
): AttachmentFileIssue | null {
    if (!file.name) return 'nameRequired';
    if (file.size <= 0) return 'fileEmpty';
    if (file.size > maxSizeMb * 1024 * 1024) return 'fileTooLarge';
    if (!isAttachmentMimeAllowed(allowedMimeTypes, file.type || 'application/octet-stream')) return 'mimeTypeNotAllowed';
    return null;
}
