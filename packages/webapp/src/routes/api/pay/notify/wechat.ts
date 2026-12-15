import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { payNotifyRoutes } from '~/server/routes/billing';

export const Route = createFileRoute('/api/pay/notify/wechat')({
    server: {
        handlers: routeHandlers(payNotifyRoutes, '/api/pay/notify/wechat'),
    },
});
