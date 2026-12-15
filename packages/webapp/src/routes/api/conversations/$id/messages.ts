import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { conversationRoutes } from '~/server/routes/conversations';

export const Route = createFileRoute('/api/conversations/$id/messages')({
    server: {
        handlers: routeHandlers(conversationRoutes, '/api/conversations/$id/messages'),
    },
});
