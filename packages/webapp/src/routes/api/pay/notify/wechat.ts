import { createFileRoute } from '@tanstack/vue-router';
import { handlePostPayNotifyWechat } from '~/server/services/billing';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/pay/notify/wechat')({
    server: {
        handlers: apiHandlers({
            POST: handlePostPayNotifyWechat,
        }),
    },
});
