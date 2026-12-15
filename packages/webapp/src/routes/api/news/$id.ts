import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { publicRoutes } from '~/server/routes/public';

export const Route = createFileRoute('/api/news/$id')({
    server: {
        handlers: routeHandlers(publicRoutes, '/api/news/$id'),
    },
});
