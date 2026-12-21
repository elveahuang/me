import { createFileRoute } from '@tanstack/vue-router';
import { handlePostAdminOrdersCleanStale } from '~/server/services/admin/orders';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/orders/clean-stale')({
    server: {
        handlers: apiHandlers({
            POST: handlePostAdminOrdersCleanStale,
        }),
    },
});
