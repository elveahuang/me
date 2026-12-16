import { createFileRoute } from '@tanstack/vue-router';
import { handlePostNotificationsRead } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/notifications/read')({
    server: {
        handlers: apiHandlers({
            POST: handlePostNotificationsRead,
        }),
    },
});
