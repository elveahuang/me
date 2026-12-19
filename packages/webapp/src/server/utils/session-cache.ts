import { memoizeForRequest } from '../request-context';
import { auth } from './auth';

/**
 * 当前请求的会话（按 Request 记忆化）：一次 HTTP 请求内路由守卫、SSR server function 与业务服务
 * 都会查会话，不缓存会重复走一遍 session 表查询与签名校验。
 * 只在同一请求上下文中复用；请求结束后 WeakMap 随 Request 一起回收。
 */
export function getRequestSession(headers: Headers) {
    return memoizeForRequest('session', () => auth.api.getSession({ headers }));
}
