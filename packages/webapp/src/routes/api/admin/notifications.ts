import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminNotifications, handlePostAdminNotifications } from '~/server/services/admin/notifications';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/notifications')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminNotifications,
            POST: handlePostAdminNotifications,
        }),
    },
});
