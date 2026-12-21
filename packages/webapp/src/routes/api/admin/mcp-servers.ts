import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminMcpServers, handlePostAdminMcpServers } from '~/server/services/admin/mcp-servers';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/mcp-servers')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminMcpServers,
            POST: handlePostAdminMcpServers,
        }),
    },
});
