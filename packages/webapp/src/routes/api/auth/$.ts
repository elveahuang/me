import { createFileRoute } from '@tanstack/vue-router';
import { betterAuthHandlers } from '~/server/services/auth';

export const Route = createFileRoute('/api/auth/$')({
    server: {
        handlers: betterAuthHandlers,
    },
});
