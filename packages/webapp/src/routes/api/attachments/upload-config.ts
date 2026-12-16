import { createFileRoute } from '@tanstack/vue-router';
import { attachmentRoutes } from '~/server/routes/attachments';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/attachments/upload-config')({
    server: {
        handlers: routeHandlers(attachmentRoutes, '/api/attachments/upload-config'),
    },
});
