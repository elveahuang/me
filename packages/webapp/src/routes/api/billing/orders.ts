import { createFileRoute } from '@tanstack/vue-router';
import { handleGetBillingOrders, handlePostBillingOrders } from '~/server/services/billing';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/billing/orders')({
    server: {
        handlers: apiHandlers({
            GET: handleGetBillingOrders,
            POST: handlePostBillingOrders,
        }),
    },
});
