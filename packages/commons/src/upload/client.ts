import {
    DEFAULT_UPLOAD_CONFIG,
    createUploadConfigLoader,
    validateAttachmentFile,
    type AttachmentFileIssue,
    type AttachmentRecord,
    type UploadConfigResponse,
} from '../contract/upload';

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
 * 固定一个很长的超时会让真正卡死的请求挂太久，所以按保守的低速率随大小伸缩。
 */
export function uploadTimeoutMs(size: number): number {
    const estimated = (Math.max(0, size) / UPLOAD_MIN_RATE_BYTES_PER_SEC) * 1000;
    return Math.min(UPLOAD_TIMEOUT_MAX_MS, Math.max(UPLOAD_TIMEOUT_MIN_MS, Math.round(estimated)));
}

export interface CreateUploadClientOptions {
    /** 读取服务端上传策略（由调用方注入平台 API 客户端） */
    fetchConfig: () => Promise<Partial<UploadConfigResponse> | null | undefined>;
    /** 上传地址（Web 相对路径，Mobile 需带 API 基址） */
    uploadUrl: string;
    /** 是否附带 Bearer token（移动端原生壳） */
    getToken?: () => string | null;
    /** 自定义提交实现（默认使用 fetch + AbortSignal.timeout） */
    submit?: (input: { url: string; form: FormData; size: number; token: string | null; timeoutMs: number; labels: UploadLabels }) => Promise<AttachmentRecord>;
}

export interface CreateUploadClientResult {
    fetchUploadConfig: (force?: boolean) => Promise<UploadConfigResponse>;
    resetUploadConfigCache: () => void;
    uploadIssueMessage: typeof uploadIssueMessage;
    uploadTimeoutMs: typeof uploadTimeoutMs;
    uploadAttachmentFile: (file: File, category: string | undefined, labels: UploadLabels) => Promise<AttachmentRecord>;
}

/** 封装两端共用的上传策略缓存 + 本地校验 + 提交逻辑 */
export function createUploadClient(options: CreateUploadClientOptions): CreateUploadClientResult {
    const loader = createUploadConfigLoader(options.fetchConfig);
    const fetchUploadConfig = (force = false) => loader.fetch(force);
    const resetUploadConfigCache = () => loader.reset();

    const defaultSubmit = async (input: { url: string; form: FormData; size: number; token: string | null; timeoutMs: number; labels: UploadLabels }) => {
        const signal = AbortSignal.timeout(input.timeoutMs);
        let res: Response;
        try {
            res = await fetch(input.url, {
                method: 'POST',
                credentials: 'include',
                body: input.form,
                headers: input.token ? { authorization: `Bearer ${input.token}` } : undefined,
                signal,
            });
        } catch (error) {
            if (signal.aborted) throw new Error(input.labels.uploadTimeout);
            throw error;
        }
        if (!res.ok) {
            const body = await res.json().catch(() => ({}));
            const payload = body as { statusMessage?: string; message?: string; error?: string };
            const message = payload?.statusMessage || payload?.message || payload?.error || `HTTP ${res.status}`;
            throw Object.assign(new Error(message), { status: res.status, data: body });
        }
        return (await res.json()) as AttachmentRecord;
    };

    const uploadAttachmentFile = async (file: File, category = 'other', labels: UploadLabels): Promise<AttachmentRecord> => {
        const config = await fetchUploadConfig();
        const mimeType = file.type || 'application/octet-stream';
        const issue = validateAttachmentFile({ name: file.name, size: file.size, type: mimeType }, config.maxFileSizeMb, config.allowedMimeTypes);
        if (issue) throw new Error(uploadIssueMessage(issue, config.maxFileSizeMb, mimeType, labels));

        const form = new FormData();
        form.append('file', file);
        form.append('category', category);
        const submit = options.submit ?? defaultSubmit;
        return submit({
            url: options.uploadUrl,
            form,
            size: file.size,
            token: options.getToken?.() ?? null,
            timeoutMs: uploadTimeoutMs(file.size),
            labels,
        });
    };

    return { fetchUploadConfig, resetUploadConfigCache, uploadIssueMessage, uploadTimeoutMs, uploadAttachmentFile };
}

export { DEFAULT_UPLOAD_CONFIG };
