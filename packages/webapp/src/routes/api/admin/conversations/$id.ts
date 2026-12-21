import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminConversationsId, handleGetAdminConversationsId } from '~/server/services/admin/conversations';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/conversations/$id')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminConversationsId,
            DELETE: handleDeleteAdminConversationsId,
        }),
    },
});
