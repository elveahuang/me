import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminConversations } from '~/server/services/admin/conversations';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/conversations')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminConversations,
        }),
    },
});
