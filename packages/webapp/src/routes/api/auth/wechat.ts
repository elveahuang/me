import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAuthWechat } from '~/server/services/auth';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/auth/wechat')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAuthWechat,
        }),
    },
});
