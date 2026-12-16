import { createFileRoute } from '@tanstack/vue-router';
import { handlePostAttachmentsComplete } from '~/server/services/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments/complete')({
    server: {
        handlers: apiHandlers({
            POST: handlePostAttachmentsComplete,
        }),
    },
});
