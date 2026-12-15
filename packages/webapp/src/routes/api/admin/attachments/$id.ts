import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { adminInfraRoutes } from '~/server/routes/admin/storage';

export const Route = createFileRoute('/api/admin/attachments/$id')({
    server: {
        handlers: routeHandlers(adminInfraRoutes, '/api/admin/attachments/$id'),
    },
});
