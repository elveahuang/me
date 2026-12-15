import { createFileRoute } from '@tanstack/vue-router';
import { publicRoutes } from '~/server/routes/public';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/notifications/read')({
    server: {
        handlers: routeHandlers(publicRoutes, '/api/notifications/read'),
    },
});
