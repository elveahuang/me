import { QueryClient } from '@tanstack/vue-query';
import { DEFAULT_QUERY_CLIENT_OPTIONS } from './index';

/**
 * 创建使用共享默认策略的 QueryClient。
 * Web 每个 SSR 请求创建独立实例，Mobile 在应用根创建单例。
 */
export function createQueryClient(options?: ConstructorParameters<typeof QueryClient>[0]): QueryClient {
    return new QueryClient(options ?? DEFAULT_QUERY_CLIENT_OPTIONS);
}
