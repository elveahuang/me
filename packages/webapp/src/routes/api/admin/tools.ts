import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminTools, handlePostAdminTools } from '~/server/services/admin/agents';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/tools')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminTools,
            POST: handlePostAdminTools,
        }),
    },
});
