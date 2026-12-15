import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { chatRoutes } from '~/server/routes/chat';

export const Route = createFileRoute('/api/completion')({
    server: {
        handlers: routeHandlers(chatRoutes, '/api/completion'),
    },
});
