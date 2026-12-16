import { createFileRoute } from '@tanstack/vue-router';
import { handleGetBillingMembership } from '~/server/services/billing';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/billing/membership')({
    server: {
        handlers: apiHandlers({
            GET: handleGetBillingMembership,
        }),
    },
});
