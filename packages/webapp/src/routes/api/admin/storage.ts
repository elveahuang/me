import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminStorage, handlePostAdminStorage } from '~/server/services/admin/storage';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/storage')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminStorage,
            POST: handlePostAdminStorage,
        }),
    },
});
