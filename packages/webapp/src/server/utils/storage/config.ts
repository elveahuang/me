import { desc, eq } from 'drizzle-orm';
import { storageConfigs, type StorageConfig } from '../../db/schema';
import { db } from '../db';
import { createApiError as createError } from '../errors';

/** 默认存储的配置缓存，避免列表接口每条附件都查一次库 */
let defaultConfigCache: { value: StorageConfig | null; at: number } | null = null;
const CONFIG_CACHE_TTL = 10_000;

export function invalidateConfigCache(): void {
    defaultConfigCache = null;
}

/** 取默认（或指定）存储配置；enabled=false 的配置不可用于新上传 */
export async function resolveStorageConfig(preferredId?: string | null): Promise<StorageConfig> {
    if (preferredId) {
        const [row] = await db.select().from(storageConfigs).where(eq(storageConfigs.id, preferredId));
        if (row && row.enabled) return row;
    }
    if (defaultConfigCache && Date.now() - defaultConfigCache.at < CONFIG_CACHE_TTL) {
        if (defaultConfigCache.value) return defaultConfigCache.value;
    }
    const rows = await db
        .select()
        .from(storageConfigs)
        .where(eq(storageConfigs.enabled, true))
        .orderBy(desc(storageConfigs.isDefault), desc(storageConfigs.createdAt));
    const value = rows[0] ?? null;
    defaultConfigCache = { value, at: Date.now() };
    if (!value) {
        throw createError({ statusCode: 503, statusMessage: '尚未配置对象存储，请联系管理员在管理后台「存储配置」中添加' });
    }
    return value;
}

/**
 * 解析「已存在附件」所属的存储配置（读取 / 下载 / 删除历史对象时用）。
 *
 * 与 resolveStorageConfig 的关键区别：**不回退到默认配置**。
 * resolveStorageConfig 面向新上传，传入的 preferredId 缺失或禁用时回退默认是合理的；
 * 但对一个 objectKey 已落库的附件，若它原来的配置被删/禁用，回退默认会
 * 用另一个桶去读取或删除同名 key——即读错/删错对象。这里改为按 id 严格解析：
 * 配置必须存在（不要求 enabled，否则禁用配置会把历史对象永久孤立），否则抛错。
 */
export async function resolveStoredStorageConfig(storageConfigId: string | null | undefined): Promise<StorageConfig> {
    if (!storageConfigId) {
        throw createError({ statusCode: 503, statusMessage: '该附件缺少存储配置信息，无法访问' });
    }
    const [row] = await db.select().from(storageConfigs).where(eq(storageConfigs.id, storageConfigId));
    if (!row) {
        throw createError({ statusCode: 503, statusMessage: '附件所属的存储配置已被删除，无法访问' });
    }
    return row;
}

/** 内部哨兵 key：表示 storageConfigId 为空（历史数据），映射到默认配置 */
const DEFAULT_CONFIG_KEY = '';

/**
 * 为一批对象（按各自的 storageConfigId）解析其存储配置，供列表/批量签发使用。
 *
 * 历史附件可能分属不同存储配置，用「当前默认配置」给全部行签名会把非默认桶的对象签成错误
 * 地址（读错桶）。这里按 id 去重后各解析一次：非空 id 走严格解析（不回退），空 id 回退默认，
 * 解析失败的项映射为 null——调用方据此把该行 URL 置空，而不是让整批请求失败。
 */
export async function resolveStorageConfigMap(ids: Array<string | null | undefined>): Promise<Map<string, StorageConfig | null>> {
    const keys = [...new Set(ids.map((id) => id ?? DEFAULT_CONFIG_KEY))];
    const entries = await Promise.all(
        keys.map(async (key): Promise<[string, StorageConfig | null]> => {
            try {
                if (key === DEFAULT_CONFIG_KEY) return [key, await resolveStorageConfig(null)];
                return [key, await resolveStoredStorageConfig(key)];
            } catch {
                return [key, null];
            }
        }),
    );
    return new Map(entries);
}

/** 从 resolveStorageConfigMap 的结果里按行的 storageConfigId 取配置 */
export function pickStorageConfig(map: Map<string, StorageConfig | null>, id: string | null | undefined): StorageConfig | null {
    return map.get(id ?? DEFAULT_CONFIG_KEY) ?? null;
}

/**
 * 归一化附件分类：只保留 `[a-z0-9_-]`，其余丢弃，空则回退 `other`。
 * category 会作为对象 key 的一个路径段写进桶里，也是列表筛选/统计的分组键，
 * 因此必须在进入 key 之前去掉 `/`、`\`、`..`、换行等字符，防止污染对象路径。
 */
export function normalizeAttachmentCategory(value: unknown): string {
    const cleaned = (typeof value === 'string' ? value : '')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '');
    return cleaned.slice(0, 32) || 'other';
}

/**
 * 归一化客户端申报的 mimeType：截到 128 字符并拒绝控制字符，非法即回退缺省值。
 * 三条上传通道（中转/直传登记/presign）都把它写进 text 列；
 * 桶未配置 allowedMimeTypes 时 isMimeAllowed 全放行，长度只能在这里兜住。
 */
export function normalizeMimeType(value: unknown, fallback = 'application/octet-stream'): string {
    const cleaned = (typeof value === 'string' ? value : '').trim().slice(0, 128);
    return cleaned && !/[\u0000-\u001f\u007f]/.test(cleaned) ? cleaned : fallback;
}

/**
 * 存储 endpoint 归一：保存（POST/PATCH）与连接自检共用一份校验。
 * test 通道原本只做去尾斜杠，畸形或非 http(s) 的 endpoint 会一路进到 SDK，
 * 最后回一句 `连接失败：Invalid URL`，而不是一个明确的 400。
 */
export function normalizeStorageEndpoint(raw: unknown): string {
    const value = String(raw ?? '').trim();
    if (!value) throw createError({ statusCode: 400, statusMessage: 'endpoint 必填（如 http://127.0.0.1:9000）' });
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        throw createError({ statusCode: 400, statusMessage: 'endpoint 不是合法 URL' });
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) {
        throw createError({ statusCode: 400, statusMessage: 'endpoint 仅允许 http/https 协议' });
    }
    return value.replace(/\/+$/, '');
}

/** 接口返回前脱敏：不暴露 secret，仅暴露"是否已配置密钥" */
export function sanitizeStorageConfig(row: StorageConfig) {
    const { accessKeyId, secretAccessKey, ...rest } = row;
    return {
        ...rest,
        accessKeyIdPreview: accessKeyId ? `${accessKeyId.slice(0, 4)}****` : '',
        hasCredentials: Boolean(accessKeyId && secretAccessKey),
    };
}
