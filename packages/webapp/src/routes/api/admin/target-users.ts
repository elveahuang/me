import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminTargetUsers } from '~/server/services/admin/storage';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/target-users')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminTargetUsers,
        }),
    },
});
