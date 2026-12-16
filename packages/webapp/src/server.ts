import { runBootstrap } from '@/server/bootstrap';
import { withRequestContext } from '@/server/request-context';
import type { Register } from '@tanstack/vue-router';
import type { RequestHandler } from '@tanstack/vue-start/server';
import { createServerEntry as createCoreServerEntry, createStartHandler, defaultStreamHandler, getRequest } from '@tanstack/vue-start/server';

runBootstrap();

const startHandler = createStartHandler(defaultStreamHandler);

const fetchHandler: RequestHandler<Register> = (request, opts) => withRequestContext(request, () => startHandler(request, opts));

export const createServerEntry = createCoreServerEntry<Register>;
export default createServerEntry({ fetch: fetchHandler });
export { getRequest };
