import { createFileRoute } from '@tanstack/vue-router';
import { getHomeData } from '~/server/fns/data';

export const Route = createFileRoute('/_app/')({
    loader: () => getHomeData(),
});
