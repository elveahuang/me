import { createFileRoute } from '@tanstack/vue-router';
import { getChatAgentPageData } from '~/server/fns/data';

export const Route = createFileRoute('/_app/_auth/chat/$agentId')({
    loader: ({ params }) => getChatAgentPageData({ data: { agentId: params.agentId } }),
});
