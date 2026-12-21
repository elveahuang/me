import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminAgentsId, handlePatchAdminAgentsId } from '~/server/services/admin/agents';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/agents/$id')({
    server: {
        handlers: apiHandlers({
            PATCH: handlePatchAdminAgentsId,
            DELETE: handleDeleteAdminAgentsId,
        }),
    },
});
