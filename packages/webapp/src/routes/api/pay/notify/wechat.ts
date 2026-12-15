import { createFileRoute } from '@tanstack/vue-router';
import { payNotifyRoutes } from '~/server/routes/billing';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/pay/notify/wechat')({
    server: {
        handlers: routeHandlers(payNotifyRoutes, '/api/pay/notify/wechat'),
    },
});
