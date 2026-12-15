import { createFileRoute } from '@tanstack/vue-router';
import { publicRoutes } from '~/server/routes/public';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/system-settings')({
    server: {
        handlers: routeHandlers(publicRoutes, '/api/system-settings'),
    },
});
