import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { adminAgentRoutes } from '~/server/routes/admin/agents';

export const Route = createFileRoute('/api/admin/agents/auto-config')({
    server: {
        handlers: routeHandlers(adminAgentRoutes, '/api/admin/agents/auto-config'),
    },
});
