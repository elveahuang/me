import { ATTACHMENT_MAX_SIZE_MB, validateAttachmentFile, type AttachmentFileIssue, type AttachmentRecord, type UploadConfigResponse } from '@commons/contract';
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

export interface UploadLabels {
    nameRequired: string;
    fileEmpty: string;
    fileTooLarge: (maxMb: number) => string;
    mimeTypeNotAllowed: (mimeType: string) => string;
    uploadTimeout: string;
}

export function uploadIssueMessage(issue: AttachmentFileIssue, maxMb: number, mimeType: string, labels: UploadLabels): string {
    if (issue === 'nameRequired') return labels.nameRequired;
    if (issue === 'fileEmpty') return labels.fileEmpty;
    if (issue === 'mimeTypeNotAllowed') return labels.mimeTypeNotAllowed(mimeType);
    return labels.fileTooLarge(maxMb);
}

/** 上传超时下限：小文件也留足 60 秒，服务端收完后往往还要转存对象存储或同步做一次向量化 */
const UPLOAD_TIMEOUT_MIN_MS = 60_000;
/** 上传超时上限：再大的文件也不让请求无限挂着 */
const UPLOAD_TIMEOUT_MAX_MS = 10 * 60_000;
/** 估算超时所用的保守最低上行速率（字节 / 秒），按它算出「再慢也该传完了」的时间 */
const UPLOAD_MIN_RATE_BYTES_PER_SEC = 50_000;

/**
 * 按文件大小估算上传超时，夹在 [60 秒, 10 分钟]。
 *
 * `$fetch` 默认 30 秒对 multipart 上传远远不够：慢网络下大文件传到一半就被判超时，
 * 而服务端那边可能已经完整收下并登记了附件，用户看到的却是失败、再传一次就多出一份重复文件。
 * 固定一个很长的超时又会让真正卡死的请求挂太久，所以按保守的低速率随大小伸缩。
 */
export function uploadTimeoutMs(size: number): number {
    const estimated = (Math.max(0, size) / UPLOAD_MIN_RATE_BYTES_PER_SEC) * 1000;
    return Math.min(UPLOAD_TIMEOUT_MAX_MS, Math.max(UPLOAD_TIMEOUT_MIN_MS, Math.round(estimated)));
}

/**
 * 带超时的 multipart 上传请求。
 *
 * 超时用 `AbortSignal.timeout` 而不是 `$fetch` 的 `timeoutMs`：后者只覆盖到响应头到达，
 * 信号却能同时中断请求体的发送。超时被中断时抛出的是通用的 AbortError，这里换成调用方传入的可读文案。
 */
export async function fetchUpload<T>(path: string, form: FormData, size: number, timeoutMessage: string): Promise<T> {
    const signal = AbortSignal.timeout(uploadTimeoutMs(size));
    try {
        return await $fetch<T>(path, { method: 'POST', body: form, signal });
    } catch (e) {
        if (signal.aborted) throw new Error(timeoutMessage);
        throw e;
    }
}

/** 与服务端 isMimeAllowed 共用 commons 契约实现，避免两端大小写/通配符规则漂移 */
/** 校验并上传单个附件：大小上限与 MIME 白名单均取自服务端上传策略，不再硬编码 20MB 或只依赖服务端拒绝 */
export async function uploadAttachmentFile(file: File, category: string, labels: UploadLabels): Promise<AttachmentRecord> {
    const config = await fetchUploadConfig();
    const mimeType = file.type || 'application/octet-stream';
    const issue = validateAttachmentFile({ name: file.name, size: file.size, type: mimeType }, config.maxFileSizeMb, config.allowedMimeTypes);
    if (issue) throw new Error(uploadIssueMessage(issue, config.maxFileSizeMb, mimeType, labels));
    const form = new FormData();
    form.append('file', file);
    form.append('category', category);
    return fetchUpload<AttachmentRecord>('/api/attachments', form, file.size, labels.uploadTimeout);
}
