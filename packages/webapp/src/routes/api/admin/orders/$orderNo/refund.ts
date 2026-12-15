import { createFileRoute } from '@tanstack/vue-router';
import { adminCoreRoutes } from '~/server/routes/admin/index';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/orders/$orderNo/refund')({
    server: {
        handlers: routeHandlers(adminCoreRoutes, '/api/admin/orders/$orderNo/refund'),
    },
});
