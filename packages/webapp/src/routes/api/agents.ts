import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAgents } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/agents')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAgents,
        }),
    },
});
