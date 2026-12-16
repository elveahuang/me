import { createFileRoute } from '@tanstack/vue-router';
import { getNewsArticleData } from '~/server/fns/data';

export const Route = createFileRoute('/_app/_auth/news/$id')({
    loader: ({ params }) => getNewsArticleData({ data: { id: params.id } }),
    head: ({ loaderData }) => ({
        meta: [{ title: loaderData?.title ? `${loaderData.title} - ME` : 'ME' }],
    }),
});
