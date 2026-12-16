import { createFileRoute } from '@tanstack/vue-router';
import { handleGetAdminSkills, handlePostAdminSkills } from '~/server/services/admin/agents';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/skills')({
    server: {
        handlers: apiHandlers({
            GET: handleGetAdminSkills,
            POST: handlePostAdminSkills,
        }),
    },
});
