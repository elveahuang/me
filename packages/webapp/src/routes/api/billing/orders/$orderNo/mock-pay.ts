import { createFileRoute } from '@tanstack/vue-router';
import { handlePostBillingOrdersOrderNoMockPay } from '~/server/services/billing';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/billing/orders/$orderNo/mock-pay')({
    server: {
        handlers: apiHandlers({
            POST: handlePostBillingOrdersOrderNoMockPay,
        }),
    },
});
