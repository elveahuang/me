import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminNotifications, handlePostAdminNotifications } from '~/server/services/admin/content';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/notifications')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminNotifications,
            POST: handlePostAdminNotifications,
        }),
    },
});
