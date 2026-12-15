import { createFileRoute } from '@tanstack/vue-router';
import { wechatAuthRoutes } from '~/server/routes/auth';
import { routeHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/auth/wechat/callback')({
    server: {
        handlers: routeHandlers(wechatAuthRoutes, '/api/auth/wechat/callback'),
    },
});
