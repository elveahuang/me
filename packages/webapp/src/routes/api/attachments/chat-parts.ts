import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { attachmentRoutes } from '~/server/routes/attachments';

export const Route = createFileRoute('/api/attachments/chat-parts')({
    server: {
        handlers: routeHandlers(attachmentRoutes, '/api/attachments/chat-parts'),
    },
});
