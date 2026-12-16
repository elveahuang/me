import { createFileRoute } from '@tanstack/vue-router';
import { handleGetBillingOrdersOrderNo } from '~/server/services/billing';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/billing/orders/$orderNo')({
    server: {
        handlers: apiHandlers({
            GET: handleGetBillingOrdersOrderNo,
        }),
    },
});
