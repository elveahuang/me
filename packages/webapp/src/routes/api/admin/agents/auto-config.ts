import { createFileRoute } from '@tanstack/vue-router';
import { handlePostAdminAgentsAutoConfig } from '~/server/services/admin/agents';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/agents/auto-config')({
    server: {
        handlers: apiHandlers({
            POST: handlePostAdminAgentsAutoConfig,
        }),
    },
});
