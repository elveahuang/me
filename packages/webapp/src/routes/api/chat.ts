import { createFileRoute } from '@tanstack/vue-router';
import { handlePostChat } from '~/server/services/chat';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/chat')({
    server: {
        handlers: apiHandlers({
            POST: handlePostChat,
        }),
    },
});
