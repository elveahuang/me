import { createFileRoute } from '@tanstack/vue-router';
import { requireAdmin } from '~/lib/guards';

export const Route = createFileRoute('/_admin')({
    beforeLoad: ({ location }) => requireAdmin(location.href),
});
