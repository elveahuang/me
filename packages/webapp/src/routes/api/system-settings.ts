import { createFileRoute } from '@tanstack/vue-router';
import { handleGetSystemSettings } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/system-settings')({
    server: {
        handlers: apiHandlers({
            GET: handleGetSystemSettings,
        }),
    },
});
