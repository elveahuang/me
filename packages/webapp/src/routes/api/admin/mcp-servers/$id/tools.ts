import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminMcpServersIdTools } from '~/server/services/admin/mcp-servers';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/mcp-servers/$id/tools')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminMcpServersIdTools,
        }),
    },
});
