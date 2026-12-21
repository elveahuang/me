import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminSystemSettings, handlePatchAdminSystemSettings } from '~/server/services/admin/settings';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/system-settings')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminSystemSettings,
            PATCH: handlePatchAdminSystemSettings,
        }),
    },
});
