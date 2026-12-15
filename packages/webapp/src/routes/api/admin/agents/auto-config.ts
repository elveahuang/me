import { createFileRoute } from '@tanstack/vue-router';
import { adminAgentRoutes } from '~/server/routes/admin/agents';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/agents/auto-config')({
    server: {
        handlers: routeHandlers(adminAgentRoutes, '/api/admin/agents/auto-config'),
    },
});
