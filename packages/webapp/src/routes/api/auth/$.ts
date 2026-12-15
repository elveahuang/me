import { createFileRoute } from '@tanstack/vue-router';
import { betterAuthHandlers } from '~/server/routes/auth';

export const Route = createFileRoute('/api/auth/$')({
    server: {
        handlers: betterAuthHandlers,
    },
});
