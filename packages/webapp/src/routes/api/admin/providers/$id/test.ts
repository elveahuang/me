import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { adminAgentRoutes } from '~/server/routes/admin/agents';

export const Route = createFileRoute('/api/admin/providers/$id/test')({
    server: {
        handlers: routeHandlers(adminAgentRoutes, '/api/admin/providers/$id/test'),
    },
});
