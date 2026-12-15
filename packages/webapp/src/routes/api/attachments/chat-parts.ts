import { createFileRoute } from '@tanstack/vue-router';
import { attachmentRoutes } from '~/server/routes/attachments';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments/chat-parts')({
    server: {
        handlers: routeHandlers(attachmentRoutes, '/api/attachments/chat-parts'),
    },
});
