import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminUsersId } from '~/server/services/admin/storage';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/users/$id')({
    server: {
        handlers: apiHandlers({
            DELETE: handleDeleteAdminUsersId,
        }),
    },
});
