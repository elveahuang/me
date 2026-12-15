import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { adminKnowledgeBaseRoutes } from '~/server/routes/admin/knowledge-bases';

export const Route = createFileRoute('/api/admin/knowledge-bases/$kbId/documents/$documentId')({
    server: {
        handlers: routeHandlers(adminKnowledgeBaseRoutes, '/api/admin/knowledge-bases/$kbId/documents/$documentId'),
    },
});
