import { createFileRoute, notFound } from '@tanstack/vue-router';
import { getContentPage } from '~/server/fns/content';

export const Route = createFileRoute('/_app/$')({
    loader: async ({ location }) => {
        const page = await getContentPage({ data: { path: location.pathname } });
        if (!page) throw notFound();
        return page;
    },
});
