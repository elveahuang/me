<script setup lang="ts">
import type { AgentDetail, ConversationSummary } from '@commons/contract';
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

const agentData = ref<AgentDetail | null>(loaderData.value?.agent ?? null);
const agentError = ref<boolean>(loaderData.value?.agentFailed ?? false);
const conversationListData = ref<ConversationSummary[]>(loaderData.value?.conversations ?? []);
const conversationListError = ref<boolean>(loaderData.value?.conversationsFailed ?? false);
const conversationsPending = ref(false);

/**
 * 会话列表按 agentId 拉取，切换智能体、改名、增删都会触发：先发后回的旧请求会把
 * 上一个智能体的会话列表写回来。只采纳最后一次发出的那次结果。
 */
let conversationsSeq = 0;

async function refreshConversations() {
    const seq = ++conversationsSeq;
    conversationsPending.value = true;
    try {
        const res = await $fetch<ConversationSummary[]>(`/api/conversations?agentId=${encodeURIComponent(agentId.value)}`);
        if (seq !== conversationsSeq) return;
        conversationListData.value = res ?? [];
        conversationListError.value = false;
    } catch {
        if (seq !== conversationsSeq) return;
        conversationListError.value = true;
    } finally {
        if (seq === conversationsSeq) conversationsPending.value = false;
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

/** 换智能体时拉取详情：路由上连续切换时，前一个智能体的迟到响应会把名称、模型盖到当前选中的那个上面 */
let agentDetailSeq = 0;

watch(agentId, async (next, prev) => {
    if (next === prev || !next) return;
    activeConversationId.value = null;
    autoSelectPending.value = true;
    workspace.value?.closeHistory();
    // 会话列表走带序号护栏的 refreshConversations（与详情并行发出）：它同样按 agentId 取数，
    // 也会被上一个智能体的迟到响应污染，不再在这里各写一份
    void refreshConversations();
    const seq = ++agentDetailSeq;
    try {
        const res = await $fetch<AgentDetail>(`/api/agents/${encodeURIComponent(next)}`);
        if (seq !== agentDetailSeq) return;
        agentData.value = res;
        agentError.value = false;
    } catch {
        if (seq !== agentDetailSeq) return;
        agentError.value = true;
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
                :initial-agent="agentData"
                bulletin-position="chat"
                @update:conversation-id="onActiveConversationChange"
                @conversation-list-stale="refreshConversations()"
                @open-history="workspace?.openHistory()"
            />
        </ConversationWorkspace>
    </div>
</template>
