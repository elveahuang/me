import { createQueryClient } from '@repo/commons/query/client';

export { createQueryClient };

/** 移动端单例 QueryClient（登录态切换时由 auth 清理缓存） */
export const queryClient = createQueryClient();
