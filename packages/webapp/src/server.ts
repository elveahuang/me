import { runBootstrap } from '@/server/bootstrap';
import { withRequestContext } from '@/server/request-context';
import { normalizeClientIpHeaders } from '@/server/utils/client-ip';
import type { Register } from '@tanstack/vue-router';
import type { RequestHandler } from '@tanstack/vue-start/server';
import { createServerEntry as createCoreServerEntry, createStartHandler, defaultStreamHandler, getRequest } from '@tanstack/vue-start/server';

runBootstrap();

const startHandler = createStartHandler(defaultStreamHandler);

/**
 * 所有 HTTP 请求的唯一入口：先把转发头规范化为已校验的客户端 IP（原地修改，见 client-ip.ts），
 * 再进入请求上下文——Better Auth 限流、getClientIp 与访问日志因此口径一致。
 */
const fetchHandler: RequestHandler<Register> = (request, opts) => withRequestContext(normalizeClientIpHeaders(request), () => startHandler(request, opts));

export const createServerEntry = createCoreServerEntry<Register>;
export default createServerEntry({ fetch: fetchHandler });
export { getRequest };
