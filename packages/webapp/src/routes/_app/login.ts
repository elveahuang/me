import { createFileRoute } from '@tanstack/vue-router';
import { requireGuest } from '~/lib/guards';

export const Route = createFileRoute('/_app/login')({
    beforeLoad: () => requireGuest(),
});
