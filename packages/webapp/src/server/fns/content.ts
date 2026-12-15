import { createServerFn } from '@tanstack/vue-start';
import { loadContentPage } from '~/lib/content';

export interface ContentPageData {
    path: string;
    body: string;
}

export const getContentPage = createServerFn({ method: 'GET' })
    .validator((data: { path: string }) => data)
    .handler(async ({ data }): Promise<ContentPageData | null> => {
        return loadContentPage(data.path);
    });
