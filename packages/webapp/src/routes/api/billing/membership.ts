import { createFileRoute } from '@tanstack/vue-router';
import { billingRoutes } from '~/server/routes/billing';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/billing/membership')({
    server: {
        handlers: routeHandlers(billingRoutes, '/api/billing/membership'),
    },
});
