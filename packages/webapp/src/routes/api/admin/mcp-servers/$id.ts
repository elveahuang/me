import { createFileRoute } from '@tanstack/vue-router';
import { adminAgentRoutes } from '~/server/routes/admin/agents';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/mcp-servers/$id')({
    server: {
        handlers: routeHandlers(adminAgentRoutes, '/api/admin/mcp-servers/$id'),
    },
});
