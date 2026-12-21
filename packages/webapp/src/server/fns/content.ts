import { createServerFn } from '@tanstack/vue-start';
import { contentPages } from '~/content/loader';

export interface ContentPageData {
    path: string;
    body: string;
}

export const getContentPage = createServerFn({ method: 'GET' })
    .validator((data: { path: string }) => data)
    .handler(async ({ data }): Promise<ContentPageData | null> => {
        const slug = data.path === '/' ? 'home' : data.path.replace(/^\/+/, '').replace(/\/+$/, '');
        const body = contentPages[`/src/content/${slug}.md`];
        if (!body) return null;
        return { path: `/${slug === 'home' ? '' : slug}`, body };
    });
