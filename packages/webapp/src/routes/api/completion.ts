import { createFileRoute } from '@tanstack/vue-router';
import { chatRoutes } from '~/server/routes/chat';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/completion')({
    server: {
        handlers: routeHandlers(chatRoutes, '/api/completion'),
    },
});
