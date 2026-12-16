import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminMcpServersId, handlePatchAdminMcpServersId } from '~/server/services/admin/agents';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/mcp-servers/$id')({
    server: {
        handlers: apiHandlers({
            PATCH: handlePatchAdminMcpServersId,
            DELETE: handleDeleteAdminMcpServersId,
        }),
    },
});
