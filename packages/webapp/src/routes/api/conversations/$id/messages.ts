import { createFileRoute } from '@tanstack/vue-router';
import { handleGetConversationsIdMessages } from '~/server/services/conversations';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/conversations/$id/messages')({
    server: {
        handlers: apiHandlers({
            GET: handleGetConversationsIdMessages,
        }),
    },
});
