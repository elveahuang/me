import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAttachmentsIdUrl } from '~/server/services/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments/$id/url')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAttachmentsIdUrl,
        }),
    },
});
