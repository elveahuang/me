<script setup lang="ts">
import type { AgentDetail, ConversationSummary } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { Link, useParams, useSearch } from '@tanstack/vue-router';
import { $fetch } from '~/lib/http';
import { Route } from './$agentId';

const { t } = useI18n();
const loaderData = Route.useLoaderData();
const params = useParams({ from: '/_app/_auth/chat/$agentId' });
const search = useSearch({ from: '/_app/_auth/chat/$agentId' }) as unknown as { value: Record<string, unknown> };
const agentId = computed(() => String(params.value.agentId ?? ''));
const requestedConversation = computed(() => (typeof search.value.c === 'string' ? search.value.c : undefined));

const agentQuery = useQuery({
    queryKey: computed(() => queryKeys.agents.detail(agentId.value)),
    queryFn: ({ signal }) => $fetch<AgentDetail>(`/api/agents/${encodeURIComponent(agentId.value)}`, { signal }),
    enabled: computed(() => Boolean(agentId.value)),
    initialData: loaderData.value?.agentFailed ? undefined : (loaderData.value?.agent ?? undefined),
});

const conversationsQuery = useQuery({
    queryKey: computed(() => queryKeys.conversations.list(agentId.value)),
    queryFn: ({ signal }) => $fetch<ConversationSummary[]>(`/api/conversations?agentId=${encodeURIComponent(agentId.value)}`, { signal }),
    enabled: computed(() => Boolean(agentId.value)),
    initialData: loaderData.value?.conversationsFailed ? undefined : (loaderData.value?.conversations ?? []),
});

const conversations = computed(() => conversationsQuery.data.value ?? []);
const conversationsPending = computed(() => conversationsQuery.isFetching.value);
const agentError = computed(() => Boolean(agentQuery.error.value) || (!agentQuery.data.value && Boolean(loaderData.value?.agentFailed)));
const conversationError = computed(() =>
    conversationsQuery.error.value || (!conversationsQuery.data.value && Boolean(loaderData.value?.conversationsFailed)) ? t('common.loadFailed') : '',
);

async function refreshConversations() {
    await conversationsQuery.refetch();
}

function resolveInitialConversation(): string | null {
    const requested = requestedConversation.value;
    if (requested && conversations.value.some((c) => c.id === requested)) return requested;
    return conversations.value[0]?.id ?? null;
}

const initialConversationId = resolveInitialConversation();
const activeConversationId = ref<string | null>(initialConversationId);
const autoSelectPending = ref(!initialConversationId);

watch(conversations, (list) => {
    if (!autoSelectPending.value || !list.length) return;
    autoSelectPending.value = false;
    activeConversationId.value = list[0]!.id;
});

watch(agentId, (next, prev) => {
    if (next === prev || !next) return;
    activeConversationId.value = null;
    autoSelectPending.value = true;
    workspace.value?.closeHistory();
});

watch(requestedConversation, (requested) => {
    if (!requested) return;
    if (!conversations.value.some((c) => c.id === requested)) return;
    autoSelectPending.value = false;
    activeConversationId.value = requested;
});

function onSelectConversation(payload: { id: string }) {
    autoSelectPending.value = false;
    activeConversationId.value = payload.id;
}

const workspace = ref<{ closeHistory(): void; openHistory(): void } | null>(null);

function onCreateConversation() {
    autoSelectPending.value = false;
    activeConversationId.value = null;
}

function onActiveConversationChange(id: string | null) {
    if (id) autoSelectPending.value = false;
    activeConversationId.value = id;
}

function onConversationDeleted(id: string) {
    if (activeConversationId.value === id) {
        activeConversationId.value = conversations.value.find((c) => c.id !== id)?.id ?? null;
    }
    void refreshConversations();
}
</script>

<template>
    <div class="space-y-3">
        <UAlert color="error" variant="soft" v-if="agentError"
            ><template #description
                ><div class="flex flex-wrap items-center justify-between gap-3">
                    <span>{{ t('agents.notFound') }}</span>
                    <Link
                        to="/chat"
                        class="app-bg-brand-soft app-text-brand-text app-border-brand-soft inline-flex shrink-0 items-center justify-center gap-1 rounded-xl border px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                        >{{ t('nav.agents') }} →</Link
                    >
                </div></template
            ></UAlert
        >

        <ConversationWorkspace
            ref="workspace"
            :conversations="conversations"
            :active-conversation-id="activeConversationId"
            :conversations-pending="conversationsPending"
            :conversation-error="conversationError"
            @select="onSelectConversation"
            @create="onCreateConversation"
            @changed="refreshConversations()"
            @deleted="onConversationDeleted"
        >
            <ChatPane
                :agent-id="agentId"
                :conversation-id="activeConversationId"
                :initial-agent="agentQuery.data.value"
                bulletin-position="chat"
                @update:conversation-id="onActiveConversationChange"
                @conversation-list-stale="refreshConversations()"
                @open-history="workspace?.openHistory()"
            />
        </ConversationWorkspace>
    </div>
</template>
