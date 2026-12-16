import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminKnowledgeBasesKbIdDocuments, handlePostAdminKnowledgeBasesKbIdDocuments } from '~/server/services/admin/knowledge-bases';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/knowledge-bases/$kbId/documents')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminKnowledgeBasesKbIdDocuments,
            POST: handlePostAdminKnowledgeBasesKbIdDocuments,
        }),
    },
});
