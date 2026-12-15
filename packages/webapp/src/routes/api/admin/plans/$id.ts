import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { adminCoreRoutes } from '~/server/routes/admin/index';

export const Route = createFileRoute('/api/admin/plans/$id')({
    server: {
        handlers: routeHandlers(adminCoreRoutes, '/api/admin/plans/$id'),
    },
});
