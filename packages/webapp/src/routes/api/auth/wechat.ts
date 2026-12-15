import { createFileRoute } from '@tanstack/vue-router';
import { routeHandlers } from '~/server/utils/api-route';
import { wechatAuthRoutes } from '~/server/routes/auth';

export const Route = createFileRoute('/api/auth/wechat')({
    server: {
        handlers: routeHandlers(wechatAuthRoutes, '/api/auth/wechat'),
    },
});
