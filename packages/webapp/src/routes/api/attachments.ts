import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAttachments, handlePostAttachments } from '~/server/services/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAttachments,
            POST: handlePostAttachments,
        }),
    },
});
