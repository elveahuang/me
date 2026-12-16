import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminBulletins, handlePostAdminBulletins } from '~/server/services/admin/content';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/bulletins')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminBulletins,
            POST: handlePostAdminBulletins,
        }),
    },
});
