import { createFileRoute } from '@tanstack/vue-router';
import { getNewsIndexData } from '~/server/fns/data';

export const Route = createFileRoute('/_app/_auth/news/')({
    loader: () => getNewsIndexData(),
});
