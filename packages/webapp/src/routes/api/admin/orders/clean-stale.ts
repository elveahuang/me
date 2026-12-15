import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { adminCoreRoutes } from '~/server/routes/admin/index';

export const Route = createFileRoute('/api/admin/orders/clean-stale')({
    server: {
        handlers: routeHandlers(adminCoreRoutes, '/api/admin/orders/clean-stale'),
    },
});
