import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminNotificationsId } from '~/server/services/admin/content';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/notifications/$id')({
    server: {
        handlers: apiHandlers({
            DELETE: handleDeleteAdminNotificationsId,
        }),
    },
});
