import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminKnowledgeBasesKbId, handlePatchAdminKnowledgeBasesKbId } from '~/server/services/admin/knowledge-bases';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/knowledge-bases/$kbId')({
    server: {
        handlers: apiHandlers({
            PATCH: handlePatchAdminKnowledgeBasesKbId,
            DELETE: handleDeleteAdminKnowledgeBasesKbId,
        }),
    },
});
