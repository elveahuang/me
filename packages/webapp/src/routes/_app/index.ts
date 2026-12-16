import { createFileRoute } from '@tanstack/vue-router';
import enUS from '~/locales/en-US';
import zhCN from '~/locales/zh-CN';
import { getHomeData } from '~/server/fns/data';

export const Route = createFileRoute('/_app/')({
    loader: () => getHomeData(),
    head: ({ matches }) => {
        const rootData = matches[0]?.loaderData as
            | { locale?: 'zh-CN' | 'en-US'; settings?: { siteTitle?: string } }
            | undefined;
        const localeMessages = rootData?.locale === 'en-US' ? enUS : zhCN;
        const siteTitle = rootData?.settings?.siteTitle ?? 'ME';
        const description = localeMessages.home.seoDescription;
        return {
            meta: [
                { name: 'description', content: description },
                { property: 'og:title', content: siteTitle },
                { property: 'og:description', content: description },
            ],
        };
    },
});
