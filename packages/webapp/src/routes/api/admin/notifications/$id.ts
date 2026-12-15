import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { adminContentRoutes } from '~/server/routes/admin/content';

export const Route = createFileRoute('/api/admin/notifications/$id')({
    server: {
        handlers: routeHandlers(adminContentRoutes, '/api/admin/notifications/$id'),
    },
});
