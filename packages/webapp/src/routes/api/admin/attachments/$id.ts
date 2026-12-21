import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminAttachmentsId } from '~/server/services/admin/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/attachments/$id')({
    server: {
        handlers: apiHandlers({
            DELETE: handleDeleteAdminAttachmentsId,
        }),
    },
});
