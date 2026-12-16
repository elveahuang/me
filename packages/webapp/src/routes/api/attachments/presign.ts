import { createFileRoute } from '@tanstack/vue-router';
import { handlePostAttachmentsPresign } from '~/server/services/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments/presign')({
    server: {
        handlers: apiHandlers({
            POST: handlePostAttachmentsPresign,
        }),
    },
});
