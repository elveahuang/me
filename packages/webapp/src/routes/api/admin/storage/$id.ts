import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminStorageId, handleGetAdminStorageId, handlePatchAdminStorageId } from '~/server/services/admin/storage';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/storage/$id')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminStorageId,
            PATCH: handlePatchAdminStorageId,
            DELETE: handleDeleteAdminStorageId,
        }),
    },
});
