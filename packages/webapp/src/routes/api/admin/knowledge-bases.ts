import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminKnowledgeBases, handlePostAdminKnowledgeBases } from '~/server/services/admin/knowledge-bases';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/knowledge-bases')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminKnowledgeBases,
            POST: handlePostAdminKnowledgeBases,
        }),
    },
});
