import { createFileRoute } from '@tanstack/vue-router';
import { adminInfraRoutes } from '~/server/routes/admin/storage';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/target-users')({
    server: {
        handlers: routeHandlers(adminInfraRoutes, '/api/admin/target-users'),
    },
});
