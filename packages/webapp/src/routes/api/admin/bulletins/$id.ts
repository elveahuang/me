import { createFileRoute } from '@tanstack/vue-router';
import { handleDeleteAdminBulletinsId, handlePatchAdminBulletinsId } from '~/server/services/admin/bulletins';
import { apiHandlers } from '~/server/utils/api-route';

export const Route = createFileRoute('/api/admin/bulletins/$id')({
    server: {
        handlers: apiHandlers({
            PATCH: handlePatchAdminBulletinsId,
            DELETE: handleDeleteAdminBulletinsId,
        }),
    },
});
