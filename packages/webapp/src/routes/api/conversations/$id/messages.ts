import { createFileRoute } from '@tanstack/vue-router';
import { conversationRoutes } from '~/server/routes/conversations';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/conversations/$id/messages')({
    server: {
        handlers: routeHandlers(conversationRoutes, '/api/conversations/$id/messages'),
    },
});
