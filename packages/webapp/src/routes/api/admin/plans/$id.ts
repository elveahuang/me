import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminPlansId, handlePatchAdminPlansId } from '~/server/services/admin/plans';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/plans/$id')({
    server: {
        handlers: apiHandlers({
            PATCH: handlePatchAdminPlansId,
            DELETE: handleDeleteAdminPlansId,
        }),
    },
});
