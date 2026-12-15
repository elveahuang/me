import { createFileRoute } from '@tanstack/vue-router';
import { adminContentRoutes } from '~/server/routes/admin/content';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/notifications/$id')({
    server: {
        handlers: routeHandlers(adminContentRoutes, '/api/admin/notifications/$id'),
    },
});
