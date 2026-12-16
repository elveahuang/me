import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAttachmentsId } from '~/server/services/attachments';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments/$id')({
    server: {
        handlers: apiHandlers({
            DELETE: handleDeleteAttachmentsId,
        }),
    },
});
