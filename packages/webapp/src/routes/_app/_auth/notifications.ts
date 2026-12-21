import { createFileRoute, redirect } from '@tanstack/vue-router';

export const Route = createFileRoute('/_app/_auth/notifications')({
    beforeLoad: () => {
        throw redirect({ href: '/profile/notifications', replace: true });
    },
});
