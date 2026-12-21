import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAuthWechatCallback } from '~/server/services/auth';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/auth/wechat/callback')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAuthWechatCallback,
        }),
    },
});
