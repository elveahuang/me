import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAttachmentsUploadConfig } from '~/server/services/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments/upload-config')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAttachmentsUploadConfig,
        }),
    },
});
