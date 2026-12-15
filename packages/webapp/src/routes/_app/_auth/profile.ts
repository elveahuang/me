import { createFileRoute } from '@tanstack/vue-router';
import { getProfilePageData } from '~/server/fns/data';

export const Route = createFileRoute('/_app/_auth/profile')({
    loader: () => getProfilePageData(),
});
