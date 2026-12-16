import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminToolsId, handlePatchAdminToolsId } from '~/server/services/admin/agents';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/tools/$id')({
    server: {
        handlers: apiHandlers({
            PATCH: handlePatchAdminToolsId,
            DELETE: handleDeleteAdminToolsId,
        }),
    },
});
