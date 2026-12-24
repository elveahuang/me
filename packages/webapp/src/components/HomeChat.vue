<script setup lang="ts">
import type { AgentSummary, ConversationSummary } from '@commons/contract';
import { queryKeys } from '@commons/query';
import type { HomeData } from '~/server/fns/data';
import { useQuery } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { $fetch } from '~/lib/http';

const { t } = useI18n();

/**
 * 首页（`/`）：单一的对话主体 + 会话侧栏。
 * 首屏数据由路由 loader（server function）注入，作为 Query 的 initialData；
 * 后续「建会话」「流结束」「改名 / 删除」等刷新由 Query 按 queryKey 合并与丢弃旧响应。
 */
const props = defineProps<{ initialData?: HomeData }>();

const agentsQuery = useQuery({
    queryKey: queryKeys.agents.list(),
    queryFn: async ({ signal }) => (await $fetch<AgentSummary[]>('/api/agents', { signal })) ?? [],
    initialData: props.initialData && !props.initialData.agentsFailed ? props.initialData.agents : undefined,
});

const conversationsQuery = useQuery({
    queryKey: queryKeys.conversations.list(),
    queryFn: async ({ signal }) => (await $fetch<ConversationSummary[]>('/api/conversations', { signal })) ?? [],
    initialData: props.initialData && !props.initialData.conversationsFailed ? props.initialData.conversations : undefined,
});

const agentsFailed = computed(() => !agentsQuery.data.value && Boolean(props.initialData?.agentsFailed));
const conversationsFailed = computed(() => !conversationsQuery.data.value && Boolean(props.initialData?.conversationsFailed));
const conversationsPending = computed(() => conversationsQuery.isFetching.value);

async function refreshAgents() {
    await agentsQuery.refetch();
}

async function refreshConversations() {
    await conversationsQuery.refetch();
}

const agentList = computed(() => agentsQuery.data.value ?? []);
const conversations = computed(() => conversationsQuery.data.value ?? []);
const conversationError = computed(() => (conversationsQuery.error.value || conversationsFailed.value ? t('common.loadFailed') : ''));
const agentError = computed(() => (agentsQuery.error.value || agentsFailed.value ? t('common.loadFailed') : ''));

const latestConversation = computed(() => conversations.value[0] ?? null);
const activeAgentId = ref<string | null>(latestConversation.value?.agentId ?? agentList.value[0]?.id ?? null);
const activeConversationId = ref<string | null>(latestConversation.value?.id ?? null);

watch(agentList, (list) => {
    if (!activeAgentId.value && list.length) activeAgentId.value = list[0]!.id;
});

function selectConversation(payload: { id: string; agentId: string }) {
    activeAgentId.value = payload.agentId;
    activeConversationId.value = payload.id;
}

const workspace = ref<{ openHistory(): void } | null>(null);

function switchAgent(id: string) {
    if (id === activeAgentId.value) return;
    activeAgentId.value = id;
    activeConversationId.value = null;
}

function onConversationDeleted(id: string) {
    if (activeConversationId.value === id) activeConversationId.value = null;
    void refreshConversations();
}

function retry() {
    void refreshAgents();
    void refreshConversations();
}
</script>

<template>
    <div class="space-y-3">
        <BulletinBanner position="home" />

        <UAlert color="error" variant="soft" v-if="agentError"
            ><template #description
                ><div class="flex flex-wrap items-center justify-between gap-3">
                    <span>{{ agentError }}</span>
                    <UButton color="primary" variant="soft" type="button" class="shrink-0 py-1.5" @click="retry">{{ t('common.retry') }}</UButton>
                </div></template
            ></UAlert
        >

        <ConversationWorkspace
            ref="workspace"
            :conversations="conversations"
            :active-conversation-id="activeConversationId"
            :conversations-pending="conversationsPending"
            :conversation-error="conversationError"
            show-agent-name
            @select="selectConversation"
            @create="activeConversationId = null"
            @changed="refreshConversations()"
            @deleted="onConversationDeleted"
        >
            <ChatPane
                :agent-id="activeAgentId"
                :conversation-id="activeConversationId"
                :agent-list="agentList"
                @update:agent-id="switchAgent"
                @update:conversation-id="(id: string | null) => (activeConversationId = id)"
                @conversation-list-stale="refreshConversations()"
                @open-history="workspace?.openHistory()"
            />
        </ConversationWorkspace>
    </div>
</template>
