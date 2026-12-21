import { createFileRoute } from '@tanstack/vue-router';
import { handlePostAttachmentsChatParts } from '~/server/services/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments/chat-parts')({
    server: {
        handlers: apiHandlers({
            POST: handlePostAttachmentsChatParts,
        }),
    },
});
