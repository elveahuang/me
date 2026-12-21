import { createFileRoute } from '@tanstack/vue-router';
import { apiNotFoundHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/$')({
    server: {
        handlers: apiNotFoundHandlers(),
    },
});
