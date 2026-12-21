import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAgentsId } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/agents/$id')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAgentsId,
        }),
    },
});
