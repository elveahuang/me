import { createFileRoute } from '@tanstack/vue-router';
import { handlePostAdminProvidersIdTest } from '~/server/services/admin/providers';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/providers/$id/test')({
    server: {
        handlers: apiHandlers({
            POST: handlePostAdminProvidersIdTest,
        }),
    },
});
