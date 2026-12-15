import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { publicRoutes } from '~/server/routes/public';

export const Route = createFileRoute('/api/notifications/unread')({
    server: {
        handlers: routeHandlers(publicRoutes, '/api/notifications/unread'),
    },
});
