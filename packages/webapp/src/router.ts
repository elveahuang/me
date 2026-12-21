import { createRouter } from '@tanstack/vue-router';
import { routeTree } from './routeTree.gen';

export function getRouter() {
    return createRouter({
        routeTree,
        scrollRestoration: true,
        defaultPreload: 'intent',
        defaultStaleTime: 5000,
    });
}

declare module '@tanstack/vue-router' {
    interface Register {
        router: ReturnType<typeof getRouter>;
    }
}
