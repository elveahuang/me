import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminTargetUsers } from '~/server/services/admin/users';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/target-users')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminTargetUsers,
        }),
    },
});
