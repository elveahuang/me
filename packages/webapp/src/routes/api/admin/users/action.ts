import { createFileRoute } from '@tanstack/vue-router';
import { handlePostAdminUsersAction } from '~/server/services/admin/storage';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/users/action')({
    server: {
        handlers: apiHandlers({
            POST: handlePostAdminUsersAction,
        }),
    },
});
