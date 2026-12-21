import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAttachmentsIdRaw } from '~/server/services/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments/$id/raw')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAttachmentsIdRaw,
        }),
    },
});
