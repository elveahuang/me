import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminSkillsId, handlePatchAdminSkillsId } from '~/server/services/admin/skills';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/skills/$id')({
    server: {
        handlers: apiHandlers({
            PATCH: handlePatchAdminSkillsId,
            DELETE: handleDeleteAdminSkillsId,
        }),
    },
});
