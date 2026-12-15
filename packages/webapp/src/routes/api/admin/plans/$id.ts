import { createFileRoute } from '@tanstack/vue-router';
import { adminCoreRoutes } from '~/server/routes/admin/index';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/plans/$id')({
    server: {
        handlers: routeHandlers(adminCoreRoutes, '/api/admin/plans/$id'),
    },
});
