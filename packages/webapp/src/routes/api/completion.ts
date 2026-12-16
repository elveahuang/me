import { createFileRoute } from '@tanstack/vue-router';
import { handlePostCompletion } from '~/server/services/chat';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/completion')({
    server: {
        handlers: apiHandlers({
            POST: handlePostCompletion,
        }),
    },
});
