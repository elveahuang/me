import { createFileRoute } from '@tanstack/vue-router';
import { handleGetNews } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/news')({
    server: {
        handlers: apiHandlers({
            GET: handleGetNews,
        }),
    },
});
