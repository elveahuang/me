import type { AttachmentRecord, UploadConfigResponse } from '@commons/contract';
import { createUploadClient, DEFAULT_UPLOAD_CONFIG } from '@commons/upload/client';
import { $fetch } from './http';

export { DEFAULT_UPLOAD_CONFIG };

const uploadClient = createUploadClient({
    fetchConfig: () => $fetch<UploadConfigResponse>('/api/attachments/upload-config'),
    uploadUrl: '/api/attachments',
    submit: async ({ url, form, token, timeoutMs, labels }) => {
        const signal = AbortSignal.timeout(timeoutMs);
        try {
            return await $fetch<AttachmentRecord>(url, {
                method: 'POST',
                body: form,
                headers: token ? { authorization: `Bearer ${token}` } : undefined,
                signal,
            });
        } catch (e) {
            if (signal.aborted) throw new Error(labels.uploadTimeout);
            throw e;
        }
    },
});

/**
 * 读取服务端下发的上传策略（后台可配置 maxFileSizeMb / allowedMimeTypes）。
 * 带 5 分钟 TTL 与并发去重，失败时回退默认值且不缓存，下次请求会自动重试。
 */
export function fetchUploadConfig(force = false): Promise<UploadConfigResponse> {
    return uploadClient.fetchUploadConfig(force);
}

export function resetUploadConfigCache(): void {
    uploadClient.resetUploadConfigCache();
}

export const { uploadIssueMessage, uploadTimeoutMs, uploadAttachmentFile } = uploadClient;
export type { UploadLabels } from '@commons/upload/client';

/**
 * 带超时的 multipart 上传请求（知识库文档等非附件上传走这里）。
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
