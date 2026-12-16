import { createFileRoute } from '@tanstack/vue-router';
import { handleGetNotificationsUnread } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/notifications/unread')({
    server: {
        handlers: apiHandlers({
            GET: handleGetNotificationsUnread,
        }),
    },
});
