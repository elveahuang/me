import { createFileRoute } from '@tanstack/vue-router';
import { publicRoutes } from '~/server/routes/public';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/agents/$id')({
    server: {
        handlers: routeHandlers(publicRoutes, '/api/agents/$id'),
    },
});
