import { createFileRoute } from '@tanstack/vue-router';
import { handleGetNotifications } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/notifications')({
    server: {
        handlers: apiHandlers({
            GET: handleGetNotifications,
        }),
    },
});
