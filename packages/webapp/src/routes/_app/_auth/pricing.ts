import { createFileRoute } from '@tanstack/vue-router';
import { getPricingPageData } from '~/server/fns/data';

export const Route = createFileRoute('/_app/_auth/pricing')({
    loader: () => getPricingPageData(),
});
