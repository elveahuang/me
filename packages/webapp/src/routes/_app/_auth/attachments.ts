import { createFileRoute } from '@tanstack/vue-router';
import { getAttachmentsIndexData } from '~/server/fns/data';

export const Route = createFileRoute('/_app/_auth/attachments')({
    loader: () => getAttachmentsIndexData(),
});
