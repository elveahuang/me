import { createFileRoute } from '@tanstack/vue-router';
import { chatRoutes } from '~/server/routes/chat';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/chat')({
    server: {
        handlers: routeHandlers(chatRoutes, '/api/chat'),
    },
});
