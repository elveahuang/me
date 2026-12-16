import { createFileRoute } from '@tanstack/vue-router';
import { handleGetNewsId } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/news/$id')({
    server: {
        handlers: apiHandlers({
            GET: handleGetNewsId,
        }),
    },
});
