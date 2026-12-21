import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminBulletins, handlePostAdminBulletins } from '~/server/services/admin/bulletins';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/bulletins')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminBulletins,
            POST: handlePostAdminBulletins,
        }),
    },
});
