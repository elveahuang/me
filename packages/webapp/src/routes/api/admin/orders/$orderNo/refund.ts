import { createFileRoute } from '@tanstack/vue-router';
import { handlePostAdminOrdersOrderNoRefund } from '~/server/services/admin/index';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/orders/$orderNo/refund')({
    server: {
        handlers: apiHandlers({
            POST: handlePostAdminOrdersOrderNoRefund,
        }),
    },
});
