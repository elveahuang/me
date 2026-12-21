import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminNews, handlePostAdminNews } from '~/server/services/admin/news';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/news')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminNews,
            POST: handlePostAdminNews,
        }),
    },
});
