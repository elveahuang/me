import { createFileRoute } from '@tanstack/vue-router';
import { handleGetPlans } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/plans')({
    server: {
        handlers: apiHandlers({
            GET: handleGetPlans,
        }),
    },
});
