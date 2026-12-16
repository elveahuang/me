import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminKnowledgeBasesKbIdDocumentsDocumentId } from '~/server/services/admin/knowledge-bases';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/knowledge-bases/$kbId/documents/$documentId')({
    server: {
        handlers: apiHandlers({
            DELETE: handleDeleteAdminKnowledgeBasesKbIdDocumentsDocumentId,
        }),
    },
});
