import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminOrders } from '~/server/services/admin/orders';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/orders')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminOrders,
        }),
    },
});
