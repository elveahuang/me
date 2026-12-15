import { createFileRoute } from '@tanstack/vue-router';
import { requireAuth } from '~/lib/guards';

export const Route = createFileRoute('/_app/_auth')({
    beforeLoad: ({ location }) => requireAuth(location.href),
});
