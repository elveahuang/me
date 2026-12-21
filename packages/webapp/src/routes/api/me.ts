import { createFileRoute } from '@tanstack/vue-router';
import { handleGetMe } from '~/server/services/public';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/me')({
    server: {
        handlers: apiHandlers({
            GET: handleGetMe,
        }),
    },
});
