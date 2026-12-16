import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminUsers } from '~/server/services/admin/storage';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/users')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminUsers,
        }),
    },
});
