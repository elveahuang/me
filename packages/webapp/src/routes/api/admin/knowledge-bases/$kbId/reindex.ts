import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminKnowledgeBasesKbIdReindex, handlePostAdminKnowledgeBasesKbIdReindex } from '~/server/services/admin/knowledge-bases';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/knowledge-bases/$kbId/reindex')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminKnowledgeBasesKbIdReindex,
            POST: handlePostAdminKnowledgeBasesKbIdReindex,
        }),
    },
});
