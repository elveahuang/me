import { contentPages } from '~/content/loader';

export function loadContentPage(path: string): { path: string; body: string } | null {
    const slug = path === '/' ? 'home' : path.replace(/^\/+/, '').replace(/\/+$/, '');
    const key = `/src/content/${slug}.md`;
    const body = contentPages[key];
    if (!body) return null;
    return { path: `/${slug === 'home' ? '' : slug}`, body };
}
