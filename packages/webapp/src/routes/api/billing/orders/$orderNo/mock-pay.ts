import { createFileRoute } from '@tanstack/vue-router';
import { billingRoutes } from '~/server/routes/billing';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/billing/orders/$orderNo/mock-pay')({
    server: {
        handlers: routeHandlers(billingRoutes, '/api/billing/orders/$orderNo/mock-pay'),
    },
});
