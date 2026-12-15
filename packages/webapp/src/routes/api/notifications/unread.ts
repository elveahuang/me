import { createFileRoute } from '@tanstack/vue-router';
import { publicRoutes } from '~/server/routes/public';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/notifications/unread')({
    server: {
        handlers: routeHandlers(publicRoutes, '/api/notifications/unread'),
    },
});
