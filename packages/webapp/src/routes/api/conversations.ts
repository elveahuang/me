import { createFileRoute } from '@tanstack/vue-router';
import { handleGetConversations, handlePostConversations } from '~/server/services/conversations';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/conversations')({
    server: {
        handlers: apiHandlers({
            GET: handleGetConversations,
            POST: handlePostConversations,
        }),
    },
});
