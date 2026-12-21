import { createFileRoute } from '@tanstack/vue-router';
import { getChatIndexData } from '~/server/fns/data';

export const Route = createFileRoute('/_app/_auth/chat/')({
    loader: () => getChatIndexData(),
});
