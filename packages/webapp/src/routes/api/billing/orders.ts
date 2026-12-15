import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { billingRoutes } from '~/server/routes/billing';

export const Route = createFileRoute('/api/billing/orders')({
    server: {
        handlers: routeHandlers(billingRoutes, '/api/billing/orders'),
    },
});
