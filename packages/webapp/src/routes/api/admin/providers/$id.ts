import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminProvidersId, handlePatchAdminProvidersId } from '~/server/services/admin/providers';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/providers/$id')({
    server: {
        handlers: apiHandlers({
            PATCH: handlePatchAdminProvidersId,
            DELETE: handleDeleteAdminProvidersId,
        }),
    },
});
