import { createFileRoute } from '@tanstack/vue-router';
import { handlePostAdminStorageIdTest } from '~/server/services/admin/storage';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/storage/$id/test')({
    server: {
        handlers: apiHandlers({
            POST: handlePostAdminStorageIdTest,
        }),
    },
});
