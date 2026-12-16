import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteConversationsId, handleGetConversationsId, handlePatchConversationsId } from '~/server/services/conversations';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/conversations/$id')({
    server: {
        handlers: apiHandlers({
            GET: handleGetConversationsId,
            PATCH: handlePatchConversationsId,
            DELETE: handleDeleteConversationsId,
        }),
    },
});
