import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminPlans, handlePostAdminPlans } from '~/server/services/admin/plans';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/plans')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminPlans,
            POST: handlePostAdminPlans,
        }),
    },
});
