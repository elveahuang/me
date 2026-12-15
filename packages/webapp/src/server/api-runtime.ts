import { dispatchApiRequest } from './api-dispatcher';

/**
 * 进程内调用本应用 API：与 TanStack Start server routes 共用同一份 route handler 表，
 * 不经过回环 HTTP。SSR server function / loader 与集成测试均使用此入口。
 */
export async function handleApiRequest(request: Request): Promise<Response> {
    return dispatchApiRequest(request);
}
