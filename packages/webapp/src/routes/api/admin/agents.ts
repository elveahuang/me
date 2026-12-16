import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminAgents, handlePostAdminAgents } from '~/server/services/admin/agents';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/agents')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminAgents,
            POST: handlePostAdminAgents,
        }),
    },
});
