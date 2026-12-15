import type { Register } from '@tanstack/vue-router';
import type { RequestHandler } from '@tanstack/vue-start/server';
import { createServerEntry as createCoreServerEntry, createStartHandler, defaultStreamHandler, getRequest } from '@tanstack/vue-start/server';
import { installServerFetcher } from './lib/server-fetch';
import { handleApiRequest } from './server/api-dispatch';
import { runBootstrap } from './server/bootstrap';
import { installServerGlobals, withRequestContext } from './server/request-context';

runBootstrap();
installServerGlobals();
installServerFetcher();

const startHandler = createStartHandler(defaultStreamHandler);

const fetchHandler: RequestHandler<Register> = async (request, opts) => {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
        return withRequestContext(request, () => handleApiRequest(request));
    }
    return withRequestContext(request, () => startHandler(request, opts));
};

export const createServerEntry = createCoreServerEntry<Register>;
export default createServerEntry({ fetch: fetchHandler });
export { getRequest };
