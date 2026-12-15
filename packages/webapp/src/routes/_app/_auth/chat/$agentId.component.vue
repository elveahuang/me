<script setup lang="ts">
import type { AgentDetail, ConversationSummary } from '@commons/contract';
import { useI18n } from 'vue-i18n';
import { getRouteApi, useParams, useSearch } from '@tanstack/vue-router';
import { $fetch } from '~/lib/http';

const { t } = useI18n();
const routeApi = getRouteApi('/_app/_auth/chat/$agentId');
const loaderData = routeApi.useLoaderData();
const params = useParams({ from: '/_app/_auth/chat/$agentId' });
const search = useSearch({ from: '/_app/_auth/chat/$agentId' }) as unknown as { value: Record<string, unknown> };
const agentId = computed(() => String(params.value.agentId ?? ''));
const requestedConversation = computed(() => (typeof search.value.c === 'string' ? search.value.c : undefined));

const agentData = ref<AgentDetail | null>(loaderData.value?.agent ?? null);
const agentError = ref<boolean>(loaderData.value?.agentFailed ?? false);
const conversationListData = ref<ConversationSummary[]>(loaderData.value?.conversations ?? []);
const conversationListError = ref<boolean>(loaderData.value?.conversationsFailed ?? false);
const conversationsPending = ref(false);

async function refreshConversations() {
    conversationsPending.value = true;
    try {
        const res = await $fetch<ConversationSummary[]>(`/api/conversations?agentId=${encodeURIComponent(agentId.value)}`);
        conversationListData.value = res ?? [];
        conversationListError.value = false;
    } catch {
        conversationListError.value = true;
    } finally {
        conversationsPending.value = false;
    }
}

const conversations = computed(() => conversationListData.value ?? []);
const conversationError = computed(() => (conversationListError.value ? t('common.loadFailed') : ''));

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

watch(agentId, async (next, prev) => {
    if (next === prev || !next) return;
    activeConversationId.value = null;
    autoSelectPending.value = true;
    workspace.value?.closeHistory();
    try {
        const [agentRes, convRes] = await Promise.all([
            $fetch<AgentDetail>(`/api/agents/${encodeURIComponent(next)}`),
            $fetch<ConversationSummary[]>(`/api/conversations?agentId=${encodeURIComponent(next)}`),
        ]);
        agentData.value = agentRes;
        agentError.value = false;
        conversationListData.value = convRes ?? [];
        conversationListError.value = false;
    } catch {
        agentError.value = true;
        conversationListError.value = true;
    }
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
        <div v-if="agentError" class="app-alert app-alert-danger flex items-center justify-between gap-3">
            <span>{{ t('agents.notFound') }}</span>
            <NuxtLink to="/chat" class="app-btn app-btn-soft shrink-0 !py-1.5">{{ t('nav.agents') }} →</NuxtLink>
        </div>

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
                :initial-agent="agentData"
                bulletin-position="chat"
                @update:conversation-id="onActiveConversationChange"
                @conversation-list-stale="refreshConversations()"
                @open-history="workspace?.openHistory()"
            />
        </ConversationWorkspace>
    </div>
</template>
