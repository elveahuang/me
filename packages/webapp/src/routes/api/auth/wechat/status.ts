import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAuthWechatStatus } from '~/server/services/auth';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/auth/wechat/status')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAuthWechatStatus,
        }),
    },
});
