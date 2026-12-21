<script setup lang="ts">
import type { AgentSummary, ConversationSummary } from '@commons/contract';
import type { HomeData } from '~/server/fns/data';
import { useI18n } from 'vue-i18n';
import { $fetch } from '~/lib/http';

const { t } = useI18n();

/**
 * 首页（`/`）：单一的对话主体 + 会话侧栏。
 * 首屏数据由路由 loader（server function）注入，客户端不再重复请求。
 */
const props = defineProps<{ initialData?: HomeData }>();

const agentListData = ref<AgentSummary[]>(props.initialData?.agents ?? []);
const conversationListData = ref<ConversationSummary[]>(props.initialData?.conversations ?? []);
const agentListError = ref<boolean>(props.initialData?.agentsFailed ?? false);
const conversationListError = ref<boolean>(props.initialData?.conversationsFailed ?? false);
const conversationsPending = ref(false);

/**
 * 两个刷新都不带参数，但「建会话」「流结束」「改名 / 删除」会在很短时间内连续触发它们：
 * 先发后回的那一次会把更新的结果覆盖回去（例如刚删掉的会话又出现在侧栏）。只采纳最后一次发出的结果。
 */
let agentsSeq = 0;
let conversationsSeq = 0;

async function refreshAgents() {
    const seq = ++agentsSeq;
    try {
        const res = await $fetch<AgentSummary[]>('/api/agents');
        if (seq !== agentsSeq) return;
        agentListData.value = res;
        agentListError.value = false;
    } catch {
        if (seq !== agentsSeq) return;
        agentListError.value = true;
    }
}

async function refreshConversations() {
    const seq = ++conversationsSeq;
    conversationsPending.value = true;
    try {
        const res = await $fetch<ConversationSummary[]>('/api/conversations');
        if (seq !== conversationsSeq) return;
        conversationListData.value = res;
        conversationListError.value = false;
    } catch {
        if (seq !== conversationsSeq) return;
        conversationListError.value = true;
    } finally {
        if (seq === conversationsSeq) conversationsPending.value = false;
    }
}

const agentList = computed(() => agentListData.value ?? []);
const conversations = computed(() => conversationListData.value ?? []);
const conversationError = computed(() => (conversationListError.value ? t('common.loadFailed') : ''));
const agentError = computed(() => (agentListError.value ? t('common.loadFailed') : ''));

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
