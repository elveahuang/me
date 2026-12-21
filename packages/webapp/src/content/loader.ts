const raw = import.meta.glob('./*.md', {
    query: '?raw',
    import: 'default',
    eager: true,
}) as Record<string, string>;

/** 构建期把 content/*.md 作为原始字符串内联（替代原 @nuxt/content 的本地 Markdown 页面）。 */
export const contentPages: Record<string, string> = Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [`/src/content/${key.replace(/^\.\//, '')}`, value]),
);
