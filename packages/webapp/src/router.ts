import { createQueryClient } from '@/lib/query-client';
import { createRouter } from '@tanstack/vue-router';
import { setupRouterSsrQueryIntegration } from '@tanstack/vue-router-ssr-query';
import { routeTree } from './routeTree.gen';

export function getRouter() {
    const queryClient = createQueryClient();
    const router = createRouter({
        routeTree,
        context: { queryClient },
        scrollRestoration: true,
        defaultPreload: 'intent',
        defaultStaleTime: 0,
    });
    setupRouterSsrQueryIntegration({ router, queryClient });
    return router;
}

declare module '@tanstack/vue-router' {
    interface Register {
        router: ReturnType<typeof getRouter>;
    }
}
