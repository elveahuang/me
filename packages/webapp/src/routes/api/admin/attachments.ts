import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminAttachments } from '~/server/services/admin/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/attachments')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminAttachments,
        }),
    },
});
