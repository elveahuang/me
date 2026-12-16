import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminProviders, handlePostAdminProviders } from '~/server/services/admin/agents';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/providers')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminProviders,
            POST: handlePostAdminProviders,
        }),
    },
});
