import { createFileRoute } from '@tanstack/vue-router';
import { handleGetHealth } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/health')({
    server: {
        handlers: apiHandlers({
            GET: handleGetHealth,
        }),
    },
});
