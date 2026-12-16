import { createFileRoute } from '@tanstack/vue-router';
import { handleGetBulletins } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/bulletins')({
    server: {
        handlers: apiHandlers({
            GET: handleGetBulletins,
        }),
    },
});
