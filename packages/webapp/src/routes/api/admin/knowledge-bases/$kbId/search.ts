import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminKnowledgeBasesKbIdSearch } from '~/server/services/admin/knowledge-bases';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/knowledge-bases/$kbId/search')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminKnowledgeBasesKbIdSearch,
        }),
    },
});
