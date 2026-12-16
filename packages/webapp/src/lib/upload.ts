import {
    ATTACHMENT_MAX_SIZE_MB,
    isAttachmentMimeAllowed,
    validateAttachmentFile,
    type AttachmentFileIssue,
    type AttachmentRecord,
    type UploadConfigResponse,
} from '@commons/contract';
import { $fetch } from './http';

/** 无服务端配置/请求失败时的兜底上传策略 */
export const DEFAULT_UPLOAD_CONFIG: UploadConfigResponse = {
    maxFileSizeMb: ATTACHMENT_MAX_SIZE_MB,
    relayMaxMb: ATTACHMENT_MAX_SIZE_MB,
    allowedMimeTypes: [],
};

let cachedConfig: UploadConfigResponse | null = null;
let inflightConfig: Promise<UploadConfigResponse> | null = null;

/**
 * 读取服务端下发的上传策略（后台可配置 maxFileSizeMb / allowedMimeTypes）。
 * 缓存成功结果，失败时回退默认值且不缓存，下次请求会重试。
 */
export async function fetchUploadConfig(force = false): Promise<UploadConfigResponse> {
    if (!force && cachedConfig) return cachedConfig;
    if (!force && inflightConfig) return inflightConfig;
    inflightConfig = $fetch<UploadConfigResponse>('/api/attachments/upload-config')
        .then((config) => {
            const normalized: UploadConfigResponse = {
                ...DEFAULT_UPLOAD_CONFIG,
                ...config,
                maxFileSizeMb:
                    Number.isFinite(Number(config?.maxFileSizeMb)) && Number(config.maxFileSizeMb) > 0
                        ? Number(config.maxFileSizeMb)
                        : DEFAULT_UPLOAD_CONFIG.maxFileSizeMb,
                relayMaxMb:
                    Number.isFinite(Number(config?.relayMaxMb)) && Number(config.relayMaxMb) > 0 ? Number(config.relayMaxMb) : DEFAULT_UPLOAD_CONFIG.relayMaxMb,
                allowedMimeTypes: Array.isArray(config?.allowedMimeTypes) ? config.allowedMimeTypes : [],
            };
            cachedConfig = normalized;
            return normalized;
        })
        .catch(() => DEFAULT_UPLOAD_CONFIG)
        .finally(() => {
            inflightConfig = null;
        });
    return inflightConfig;
}

export function resetUploadConfigCache(): void {
    cachedConfig = null;
}

export interface UploadLabels {
    nameRequired: string;
    fileEmpty: string;
    fileTooLarge: (maxMb: number) => string;
    mimeTypeNotAllowed: (mimeType: string) => string;
}

export function uploadIssueMessage(issue: AttachmentFileIssue, maxMb: number, mimeType: string, labels: UploadLabels): string {
    if (issue === 'nameRequired') return labels.nameRequired;
    if (issue === 'fileEmpty') return labels.fileEmpty;
    if (issue === 'mimeTypeNotAllowed') return labels.mimeTypeNotAllowed(mimeType);
    return labels.fileTooLarge(maxMb);
}

/** 与服务端 isMimeAllowed 共用 commons 契约实现，避免两端大小写/通配符规则漂移 */
export function isUploadMimeAllowed(config: UploadConfigResponse, mimeType: string): boolean {
    return isAttachmentMimeAllowed(config.allowedMimeTypes, mimeType);
}

/** 校验并上传单个附件：大小上限与 MIME 白名单均取自服务端上传策略，不再硬编码 20MB 或只依赖服务端拒绝 */
export async function uploadAttachmentFile(file: File, category: string, labels: UploadLabels): Promise<AttachmentRecord> {
    const config = await fetchUploadConfig();
    const mimeType = file.type || 'application/octet-stream';
    const issue = validateAttachmentFile({ name: file.name, size: file.size, type: mimeType }, config.maxFileSizeMb, config.allowedMimeTypes);
    if (issue) throw new Error(uploadIssueMessage(issue, config.maxFileSizeMb, mimeType, labels));
    const form = new FormData();
    form.append('file', file);
    form.append('category', category);
    return $fetch<AttachmentRecord>('/api/attachments', { method: 'POST', body: form });
}
