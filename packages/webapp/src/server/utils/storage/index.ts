import { clearS3Clients } from './client';
import { invalidateConfigCache } from './config';

/** 清空存储配置与 S3 客户端缓存（管理端配置变更后调用） */
export function invalidateStorageConfigCache(): void {
    invalidateConfigCache();
    clearS3Clients();
}

/**
 * 存储适配层入口：按职责拆分为 config / client / policy / quota / world。
 * 对外保持原有导出集合不变。
 */
export * from './client';
export * from './config';
export * from './policy';
export * from './quota';
export * from './world';
