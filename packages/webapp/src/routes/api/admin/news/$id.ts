import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminNewsId, handleGetAdminNewsId, handlePatchAdminNewsId } from '~/server/services/admin/content';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/news/$id')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminNewsId,
            PATCH: handlePatchAdminNewsId,
            DELETE: handleDeleteAdminNewsId,
        }),
    },
});
