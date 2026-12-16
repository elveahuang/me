import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminStats } from '~/server/services/admin/index';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/stats')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminStats,
        }),
    },
});
