<script setup lang="ts">
import { extractApiError, formatBytes, formatDateTime, isQuotaError, type AttachmentRecord, type ChatMessage } from '@commons/contract';
import type { AgentDetail, AgentSummary } from '@commons/contract';
import type { UIMessage } from '@tanstack/ai-vue';
import { useI18n } from 'vue-i18n';
import { downloadMarkdownFile, formatConversationMarkdown } from '@commons/markdown-export';
import { useChatAttachments } from '~/composables/useChatAttachments';
import { buildSendContent, createChatClient, createChatState, toClientMessages, toExportMessages, type ChatState } from '~/composables/useTanStackChat';
import { Link } from '@tanstack/vue-router';
import { isImeEnter } from '~/utils/keyboard';

/**
 * 对话主视窗：首页（`/`）与智能体对话页（`/chat/:agentId`）共用。
 *
 * 受控设计：智能体（agentId）与当前会话（conversationId）都由父级持有，本组件只负责渲染与交互。
 * - agentId 变化 → 重新取详情（能力徽标 / 导出头部）
 * - conversationId 变成具体 id → 拉历史并重建 Chat 实例；变成 null → 复位成全新对话
 * - 首次发送才会真正落库建会话，然后通过 update:conversationId 交回父级
 *
 * 首页比对话页多两处：传入完整 agentList 时头部出现智能体切换器（切换交回父级决定，
 * 通常意味着开一段新对话）；宣传栏位置用 home。
 */
const props = withDefaults(
    defineProps<{
        /** 当前绑定的智能体；null 表示首页尚未选择 */
        agentId: string | null;
        /** 当前打开的会话；null 表示全新对话（尚未落库） */
        conversationId?: string | null;
        /** 智能体清单：多于一项时头部渲染切换器 */
        agentList?: AgentSummary[];
        /** 父级已取回的详情（SSR），命中时不再重复请求 */
        initialAgent?: AgentDetail | null;
        /**
         * 组件内渲染的宣传栏位置；不传就不渲染（首页的 home 位置横幅由 HomeChat 放在页面顶部，
         * 比塞进对话卡片更符合「首页公告」的观感）。管理端可投放 chat / home / global 位置。
         */
        bulletinPosition?: 'home' | 'chat' | null;
    }>(),
    { conversationId: null, agentList: () => [], initialAgent: null, bulletinPosition: null },
);

const emit = defineEmits<{
    /** 用户在面板里换了智能体：由父级决定是否连带开新对话 */
    'update:agentId': [id: string];
    /** 首次发送建出会话、或点了「新对话」：父级同步自己的高亮状态 */
    'update:conversationId': [id: string | null];
    /** 服务端会话列表可能已变化（新建、自动回填标题）：父级刷新侧栏 */
    'conversation-list-stale': [];
    /** 移动端点头部的历史按钮：会话侧栏 < md 隐藏，由父级打开会话历史抽屉 */
    'open-history': [];
}>();

const { t, locale } = useI18n();
const {
    pendingAttachments,
    attachPickerOpen,
    attachOptions,
    attachLoading,
    attachError,
    chatFileInput,
    uploadingInChat,
    resolveChatParts,
    openAttachPicker,
    pickAttachment,
    removePending,
    onChatFileChange,
    clearPending,
} = useChatAttachments();

const agent = ref<AgentDetail | null>(props.initialAgent);
const chat = shallowRef<ChatState | null>(null);
/** 已加载的会话 id：用于避免父级同步回同一个 id 时重复拉历史 */
const loadedConversationId = ref<string | null>(null);
const conversationTitle = ref('');
/**
 * 侧栏改名后同步标题：面板只在载入历史时取过一次 title，PATCH 成功不会回灌，
 * 于是「改了名再导出」出来的 Markdown 文档标题与文件名还是旧的。只认当前打开的那一段。
 */
const renamedConversation = useState<{ id: string; title: string } | null>('conversation-renamed', () => null);
watch(renamedConversation, (renamed) => {
    if (renamed && renamed.id === loadedConversationId.value) conversationTitle.value = renamed.title;
});
const input = ref('');
const scrollRef = ref<HTMLElement | null>(null);

/**
 * 建会话与附件解析都要 await，期间按钮仍是「发送」；连点会重复发送。
 * 与 submitError 必须在 resetLocal 之前声明：下面的 immediate watcher 会调用 resetLocal。
 */
const submitting = ref(false);
/** 发送前的本地错误（如建会话失败）。独立于 chat.error，避免被 ChatClient 的流状态覆盖。 */
const submitError = ref('');

const currentSummary = computed(() => props.agentList.find((item) => item.id === props.agentId) ?? null);
const agentName = computed(() => agent.value?.name || currentSummary.value?.name || t('chat.welcomeTitle'));
const agentEmoji = computed(() => agent.value?.emoji || agent.value?.avatar || currentSummary.value?.emoji || currentSummary.value?.avatar || '🤖');

/** 详情只用于能力徽标与导出头部，取不到不影响对话本身 */
let agentDetailToken = 0;

async function ensureAgentDetail(id: string) {
    if (agent.value?.id === id) return;
    if (props.initialAgent?.id === id) {
        agent.value = props.initialAgent;
        return;
    }
    // 与 loadConversation 同一套护栏：首页切换器连点时，前一个智能体的迟到响应
    // 会把名称/模型/能力徽标盖到刚选中的那个上面（移动端 loadAgentInfo 已有等价逻辑）
    const token = ++agentDetailToken;
    agent.value = null;
    try {
        // id 可能来自路由参数或 localStorage 里的收藏（两者都可被用户改写），
        // 不编进单个路径段就会让 `..%2F..` 之类的取值把请求改写到别的接口上
        const detail = await $fetch<AgentDetail>(`/api/agents/${encodeURIComponent(id)}`);
        if (token !== agentDetailToken) return;
        agent.value = detail;
    } catch {
        if (token !== agentDetailToken) return;
        agent.value = null;
    }
}

/* ---------------- 会话加载 ---------------- */

let loadToken = 0;

/** 历史加载失败（区别于「空会话」）与快速切换会话时的过期响应护栏 */
const loadError = ref('');
/** 失败的具体会话：重试按钮据此重放，不依赖侧栏当前项 */
const failedConversationId = ref<string | null>(null);
/** 已载入会话所属的智能体：换人后同一个会话 id 也要重新按新归属处理 */
const loadedAgentId = ref<string | null>(null);

function buildChat(conversationId: string, agentId: string, history: UIMessage[] = []): ChatState {
    const client = createChatClient({
        url: '/api/chat',
        agentId,
        conversationId,
        initialMessages: history,
    });
    return createChatState(client);
}

/**
 * 丢弃 Chat 实例前必须中断在途流并释放订阅。
 *
 * 实例是 shallowRef，换会话/新建对话/卸载只是把引用换掉，TanStack ChatClient 的 SSE 是 fetch reader，
 * 没有 GC 会替它收尾：老会话的生成会一直跑到自然结束，并与新会话的流并发。
 */
function disposeChat(instance: ChatState | null) {
    if (!instance) return;
    try {
        instance.stop();
    } catch {
        // 已结束的流 stop 是幂等空操作
    }
    instance.dispose();
}

/**
 * 错误横幅上的「重试」走 SDK 的 reload，完全绕开 handleSubmit 里那套并发护栏，
 * 所以自己必须把同样的门补上：活动流期间点它会并发发出第二个 /api/chat——
 * 两条流交错写同一个 Chat 实例，额度多扣一次，而 stop() 只切得断最后那一条。
 */
function handleRegenerate() {
    const current = chat.value;
    if (submitting.value || !current || current.status === 'streaming' || current.status === 'submitted') return;
    void current.reload();
}

async function loadConversation(id: string) {
    // 只在客户端拉历史：SSR 阶段 `$fetch` 不带请求 cookie，服务端渲染时拉取会 401。
    // 父级因此在 onMounted 之后才决定要打开哪个会话。
    if (import.meta.env.SSR) return;
    const agentId = props.agentId;
    if (!agentId) return;
    disposeChat(chat.value);
    chat.value = null;
    // 立刻作废「已载入会话」的标记：否则加载失败后它们仍指向上一个会话，用户点回那一段时
    // 会命中 props watcher 里的早退判断（本地状态已就绪），面板却停在失败后的空状态
    loadedConversationId.value = null;
    loadedAgentId.value = null;
    const token = ++loadToken;
    loadError.value = '';
    submitError.value = '';
    try {
        const res = await $fetch<{ conversation?: { title?: string }; messages: ChatMessage[] }>(`/api/conversations/${encodeURIComponent(id)}`);
        // 迟到的响应可能覆盖用户随后点击的会话，只有最新一次切换可以写入状态
        if (token !== loadToken) return;
        failedConversationId.value = null;
        chat.value = buildChat(id, agentId, toClientMessages(res.messages ?? []));
        loadedConversationId.value = id;
        loadedAgentId.value = agentId;
        conversationTitle.value = res.conversation?.title || '';
        nextTick(scrollToBottom);
    } catch (e) {
        if (token !== loadToken) return;
        failedConversationId.value = id;
        loadError.value = extractApiError(e, t('common.error'));
    }
}

/** 复位成全新对话：不预建会话，等首次发送时再落库（避免误点产生空会话） */
function resetLocal() {
    disposeChat(chat.value);
    loadToken += 1;
    failedConversationId.value = null;
    chat.value = null;
    loadedConversationId.value = null;
    loadedAgentId.value = null;
    conversationTitle.value = '';
    loadError.value = '';
    submitError.value = '';
}

/**
 * 父级是「要显示什么」的唯一权威：本组件不去纠正父级状态，只在 props 变化后对齐本地状态。
 *
 * 读的是 agentId 与 conversationId 的组合，而不是分别监听：父级切换会话时两者在同一次 flush 里一起改，
 * 分开监听会看到「新智能体 + 旧会话」这种从未存在过的中间态。只按最终组合决定：有会话就载入，没有就复位。
 */
watch(
    () => [props.agentId, props.conversationId] as const,
    ([agentId, conversationId], previous) => {
        const previousAgentId = previous?.[0] ?? null;
        const previousConversationId = previous?.[1] ?? null;

        if (agentId !== previousAgentId) {
            if (agentId) void ensureAgentDetail(agentId);
            else {
                // 交回父级清空也要作废在途详情，否则迟到的响应会把「未选中」状态又填回一个智能体
                agentDetailToken += 1;
                agent.value = null;
            }
        }

        if (!conversationId) {
            // 全新对话（首屏、点「新对话」、或父级换绑后清空）
            resetLocal();
            return;
        }
        // 只有智能体变了、会话没换：会话归属已经变了，不能把它挂到新智能体的 transport 上续聊
        // （服务端只校验会话归属，不校验 agent 是否匹配）。交回父级清空，而不是自作主张改写父级状态。
        if (agentId !== previousAgentId && conversationId === previousConversationId) {
            emit('update:conversationId', null);
            return;
        }
        // 自己刚建出来的会话：本地状态已就绪，不必回源覆盖
        if (loadedConversationId.value === conversationId && loadedAgentId.value === agentId) return;
        void loadConversation(conversationId);
    },
    { immediate: true },
);

/* ---------------- 发送 ---------------- */

/**
 * 输入法合成态下按 Enter 是在确认候选词，不是发送。
 * submit 事件不带键盘信息，只能在 keydown 上先记一笔：表单的隐式提交是同一次 keydown 的默认行为，
 * 一定先于这里排的复位执行；复位放在定时器里而不是 keyup，是为了不把标记留到之后的鼠标点击发送上。
 */
let composingEnter = false;
let composingTimer: ReturnType<typeof setTimeout> | undefined;

function onInputKeydown(event: KeyboardEvent) {
    if (!isImeEnter(event)) return;
    composingEnter = true;
    if (composingTimer !== undefined) clearTimeout(composingTimer);
    composingTimer = setTimeout(() => {
        composingEnter = false;
        composingTimer = undefined;
    }, 0);
}

/** 服务端在写消息之前就拒绝了这一轮（4xx：限流 / 配额 / 权限 / 参数）——此时会话里不会留下任何消息 */
function isRejectedBeforeWrite(error: Error | undefined): boolean {
    const status = (error as { status?: unknown } | undefined)?.status;
    return typeof status === 'number' && status >= 400 && status < 500;
}

/** assistant 是否已经产出过实质内容：文本 / 思考有非空白字，或出现工具调用、图片等其它 part */
function hasAssistantOutput(instance: ChatState): boolean {
    return instance.messages.some((message) => {
        if (message.role !== 'assistant') return false;
        return message.parts.some((part) => {
            const raw = part as { type?: unknown; content?: unknown };
            if (raw.type !== 'text' && raw.type !== 'thinking') return true;
            return typeof raw.content === 'string' && raw.content.trim().length > 0;
        });
    });
}

/**
 * 把本次提交刚建出来、还没产生任何消息的会话删掉（尽力而为）。
 *
 * 首轮就被服务端拒绝时，数据库与侧栏里会留下一条空的「新建会话」；面板已被换走时它同样没人收拾。
 * 删不掉也只是多一条空会话，不值得再弹一个错误盖住真正的原因，所以失败静默。
 * `restore` 在请求返回后才执行：这段时间里用户可能已经切走，由它自己再判断一次要不要动面板。
 */
async function discardEmptyNewConversation(id: string | null, restore: (() => void) | null) {
    if (!id) return;
    try {
        await $fetch(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
    } catch {
        // 见上：清理失败不打扰用户
    }
    emit('conversation-list-stale');
    restore?.();
}

/** 空会话收拾掉之后：面板仍是这个实例时复位成全新对话，并把用户刚才的文字与附件放回输入区 */
function restoreAfterDiscard(instance: ChatState, text: string, attachments: AttachmentRecord[], failure: unknown) {
    if (chat.value !== instance) return;
    resetLocal();
    emit('update:conversationId', null);
    // 用户可能已经在输入下一条：把原文字接在前面，而不是盖掉新输入的内容
    input.value = text + input.value;
    pendingAttachments.value = attachments;
    // emit 会让父级把 conversationId 清成 null，props watcher 随后还会再跑一次 resetLocal（清空 submitError）：
    // 失败原因必须等那一轮过去再写，否则用户只看到会话凭空消失、不知道为什么
    nextTick(() => {
        if (chat.value === null) submitError.value = describeChatError(failure);
    });
}

async function handleSubmit(overrideText?: string) {
    // 输入法正在上屏候选词时触发的提交（Safari 会把它当成普通 Enter）直接忽略
    if (composingEnter) return;
    const text = (overrideText ?? input.value).trim();
    // 允许只发附件（无文字）
    if (!text && !pendingAttachments.value.length) return;
    if (submitting.value) return;
    /**
     * 生成期间不再发第二条。输入框在 <form @submit.prevent> 里，回车始终会提交表单，
     * 而 sending 之类的预检标记只覆盖「建会话/解析附件」那几毫秒——流一旦跑起来就复位了。
     * ChatClient 在活动流期间应拒绝新发送：同一段会话并行跑出两个 /api/chat，各扣一次额度、
     * 各存一条 assistant 消息，两条流还交错写同一个实例；此时界面上只有「停止」。
     * 这里直接忽略而不是清空输入：用户的文字要留着，等本轮结束再发。
     */
    if (chat.value && (chat.value.status === 'streaming' || chat.value.status === 'submitted')) return;

    const agentId = props.agentId;
    if (!agentId) {
        submitError.value = t('chat.selectAgentFirst');
        return;
    }

    submitting.value = true;
    /** 本次提交新建出来的会话：还没来得及产生任何消息就失败时，据此把这个空会话收拾干净 */
    let createdConversationId: string | null = null;
    try {
        // 首次发送时自动创建会话。创建失败必须保留输入内容：
        // 否则用户输入被清空又没发出去，只能重新敲一遍。
        let current: ChatState;
        if (chat.value) {
            current = chat.value;
        } else {
            try {
                const created = await $fetch<{ id: string }>('/api/conversations', { method: 'POST', body: { agentId } });
                createdConversationId = created.id;
                current = buildChat(created.id, agentId);
                chat.value = current;
                loadedConversationId.value = created.id;
                loadedAgentId.value = agentId;
                conversationTitle.value = t('chat.newChat');
                emit('update:conversationId', created.id);
                emit('conversation-list-stale');
            } catch (e) {
                submitError.value = extractApiError(e, t('common.error'));
                return;
            }
        }

        // 失败回滚时要原样放回的附件快照（clearPending 会清掉待发送列表）
        const pendingSnapshot = [...pendingAttachments.value];
        const files = await resolveChatParts(pendingAttachments.value).catch((e: unknown) => {
            // resolveChatParts 自身带回退、正常不会抛；但本函数的调用方是 void handleSubmit()，
            // 真抛了就是一个未处理拒绝，还会留下刚建出来、一条消息都没有的空会话
            void discardEmptyNewConversation(createdConversationId, () => restoreAfterDiscard(current, text, pendingSnapshot, e));
            return null;
        });
        if (files === null) return;
        /**
         * 建会话与解析附件这两次 await 期间，用户可能点侧栏换到别的会话、或点「新对话」。
         * 那时 chat.value 已被换成（或清成）另一个实例，而 current 是被丢弃的那个 ——
         * 在它上面 send 照样发出真实请求，于是变成一次「看不见的发送」：额度已扣、消息落进用户已经离开的那段会话，
         * 界面却停在别处，而输入框马上要被清空。所以清空之前先确认面板没被换走；
         * 换走就放弃这一次，文字与附件都留在输入区，用户看得见、也不需要重敲。
         */
        if (chat.value !== current) {
            // 这次发送作废时，本次新建的会话同样还没产生任何消息，一并收拾掉（不动用户现在的输入区）
            void discardEmptyNewConversation(createdConversationId, null);
            return;
        }
        input.value = '';
        clearPending();
        submitError.value = '';
        // TanStack ChatClient 的多模态发送：{ content: [...content parts] }。
        // send() 在流失败时通常也是 resolve（错误写进 error 状态），只有传输层异常才 reject，
        // 所以两条收尾路径都要走到：刚建出来的会话首轮就被服务端拒绝（限流 / 配额 / 权限）时，
        // 服务端在写消息之前就返回了，不留住的话数据库与侧栏里就多出一条空会话
        const onSettled = (rejection?: unknown) => {
            if (rejection !== undefined && chat.value === current) submitError.value = extractApiError(rejection, t('common.error'));
            if (!isRejectedBeforeWrite(current.error) || hasAssistantOutput(current)) return;
            void discardEmptyNewConversation(createdConversationId, () => restoreAfterDiscard(current, text, pendingSnapshot, current.error));
        };
        void current.send(buildSendContent(text, files)).then(
            () => onSettled(),
            (error: unknown) => onSettled(error),
        );
        nextTick(scrollToBottom);
    } finally {
        submitting.value = false;
    }
}

const isQuotaExceeded = computed(() => isQuotaError(chat.value?.error));

/** 统一的错误文案（ChatClient / 服务端错误对象结构差异较大，交给契约层归一化）；401/402/429 兜底文案按当前语言传入 */
function describeChatError(error: unknown) {
    return extractApiError(error, t('common.error'), {
        unauthorized: t('common.errorUnauthorized'),
        quotaExceeded: t('common.errorQuotaExceeded'),
        rateLimited: t('common.errorRateLimited'),
    });
}
const errorText = computed(() => describeChatError(chat.value?.error));

watch(
    () => chat.value?.messages.length,
    () => {
        if (showScrollBottom.value) {
            hasNewMessage.value = true;
        } else {
            nextTick(scrollToBottom);
        }
    },
);

watch(
    () => chat.value?.status,
    (status, previous) => {
        // 兼容旧行为：状态回到 ready 流结束后通知侧栏刷新（createChatState 已同步触发）
        if (status === 'ready' && (previous === 'streaming' || previous === 'submitted')) emit('conversation-list-stale');
    },
);

// 路由切走即销毁面板：本地状态随之消失，但在途的 SSE 不会因为组件销毁而停，
// 不中断的话用户「离开聊天页」后浏览器仍在接收上一轮的流。
onBeforeUnmount(() => {
    const current = chat.value;
    if (current) {
        disposeChat(current);
        chat.value = null;
    }
    if (composingTimer !== undefined) clearTimeout(composingTimer);
});

/* ---------------- 滚动 ---------------- */

const showScrollBottom = ref(false);
const hasNewMessage = ref(false);

function onScroll() {
    if (!scrollRef.value) return;
    const { scrollTop, scrollHeight, clientHeight } = scrollRef.value;
    const distanceToBottom = scrollHeight - scrollTop - clientHeight;
    showScrollBottom.value = distanceToBottom > 160;
    if (!showScrollBottom.value) {
        hasNewMessage.value = false;
    }
}

function scrollToBottom() {
    scrollRef.value?.scrollTo({ top: scrollRef.value.scrollHeight, behavior: 'smooth' });
    showScrollBottom.value = false;
    hasNewMessage.value = false;
}

function fillPrompt(prompt: string) {
    input.value = prompt;
}

/* ---------------- 智能体切换与导出 ---------------- */

const agentPickerOpen = ref(false);
const agentSearch = ref('');

const filteredAgentOptions = computed(() => {
    const q = agentSearch.value.trim().toLowerCase();
    if (!q) return props.agentList;
    return props.agentList.filter((item) => item.name.toLowerCase().includes(q) || item.description?.toLowerCase().includes(q));
});

const switchable = computed(() => props.agentList.length > 1);

function openAgentPicker() {
    agentSearch.value = '';
    agentPickerOpen.value = true;
}

/** 换智能体：已产生的会话不能换人续聊，交给父级同时把 conversationId 清空 */
function selectAgent(id: string) {
    agentPickerOpen.value = false;
    if (id === props.agentId) return;
    emit('update:agentId', id);
}

// 导出当前对话为 Markdown 文件
function exportMarkdown() {
    const messages = chat.value?.messages ?? [];
    if (!messages.length) {
        // 按钮本就由 v-if="chat?.messages?.length" 隐藏，这里是「点击瞬间实例被切成空会话」的竞态兜底，
        // 就地 return 即可，不需要再弹原生 alert
        return;
    }
    const title = conversationTitle.value || t('chat.newChat');
    const md = formatConversationMarkdown({
        title,
        agentName: agentName.value,
        model: agent.value?.model || 'default',
        exportTime: formatDateTime(new Date().toISOString(), locale.value),
        messages: toExportMessages(messages),
        labels: {
            doc: t('chat.exportDoc'),
            untitled: t('chat.exportUntitled'),
            agent: t('chat.exportAgent'),
            agentDefault: t('chat.exportAgentDefault'),
            model: t('chat.exportModel'),
            modelDefault: t('chat.exportModelDefault'),
            exportedAt: t('chat.exportExportedAt'),
            user: t('chat.exportRoleUser'),
            reasoning: t('chat.exportReasoning'),
            attachment: t('chat.attachedFile'),
            open: t('chat.exportOpen'),
            toolCall: t('chat.toolCall'),
        },
    });
    downloadMarkdownFile(`${title}_${new Date().toISOString().slice(0, 10)}`, md);
}

const starterPrompts = computed(() => [t('chat.starterPrompts.0'), t('chat.starterPrompts.1'), t('chat.starterPrompts.2')]);
</script>

<template>
    <section class="app-border-line app-bg-surface relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border shadow-sm">
        <!-- 顶部信息条：智能体（首页可切换）+ 导出 / 新对话 -->
        <div
            class="flex items-center justify-between gap-2 px-4 py-3"
            style="border-bottom: 1px solid var(--app-border-color-subtle); background-color: var(--app-surface-fill-light)"
        >
            <div class="flex min-w-0 items-center gap-3">
                <!-- 移动端会话历史入口：侧栏 < md 隐藏，抽屉由父级摆放。
                     按钮外层包 md:hidden 容器而非在 .inline-flex items-center justify-center gap-1 rounded-xl border border-transparent px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55 上加变体：
                     主题 CSS 未分层，.inline-flex items-center justify-center gap-1 rounded-xl border border-transparent px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55 的 display 会压掉 utilities 层的 md:hidden。 -->
                <div class="md:hidden">
                    <UButton
                        color="neutral"
                        variant="ghost"
                        square
                        type="button"
                        :title="t('chat.recentConversations')"
                        :aria-label="t('chat.recentConversations')"
                        @click="emit('open-history')"
                    >
                        <AppIcon name="menu" :size="18" />
                    </UButton>
                </div>
                <button
                    v-if="switchable"
                    type="button"
                    class="app-border-brand-soft app-bg-brand-soft inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-xl"
                    :title="t('chat.switchAgent')"
                    :aria-label="t('chat.switchAgent')"
                    @click="openAgentPicker"
                >
                    {{ agentEmoji }}
                </button>
                <div
                    v-else
                    class="app-border-brand-soft app-bg-brand-soft inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border text-xl"
                >
                    {{ agentEmoji }}
                </div>

                <div class="min-w-0">
                    <div class="flex flex-wrap items-center gap-2">
                        <button
                            v-if="switchable"
                            type="button"
                            class="app-hover-text-brand flex min-w-0 items-center gap-1 text-sm font-bold transition-colors"
                            :title="t('chat.switchAgent')"
                            @click="openAgentPicker"
                        >
                            <span class="truncate">{{ agentName }}</span>
                            <AppIcon name="chevron-down" :size="15" class="shrink-0" />
                        </button>
                        <h2 v-else class="truncate text-sm font-bold">{{ agentName }}</h2>

                        <UBadge color="neutral" variant="soft" size="xs" class="rounded-full font-mono">{{ agent?.model || 'deepseek-chat' }}</UBadge>
                        <UBadge
                            color="primary"
                            variant="soft"
                            size="xs"
                            v-if="agent?.temperature !== null && agent?.temperature !== undefined"
                            class="rounded-full"
                        >
                            Temp {{ agent.temperature }}
                        </UBadge>
                        <UBadge color="neutral" variant="soft" size="xs" v-if="agent?.tools?.length" class="rounded-full"> 🛠️ {{ agent.tools.length }} </UBadge>
                        <UBadge color="neutral" variant="soft" size="xs" v-if="agent?.skills?.length" class="rounded-full">
                            🧩 {{ agent.skills.length }}
                        </UBadge>
                        <UBadge
                            color="neutral"
                            variant="soft"
                            size="xs"
                            v-if="agent?.knowledgeBases?.length"
                            class="rounded-full"
                            :title="agent.knowledgeBases.map((k) => k.name).join('、')"
                        >
                            📚 {{ agent.knowledgeBases.length }}
                        </UBadge>
                        <UBadge
                            color="neutral"
                            variant="soft"
                            size="xs"
                            v-if="agent?.mcpServers?.length"
                            class="rounded-full"
                            :title="agent.mcpServers.map((m) => m.name).join('、')"
                        >
                            🔌 {{ agent.mcpServers.length }}
                        </UBadge>
                    </div>
                    <p class="app-text-faint truncate text-xs">{{ agent?.description || currentSummary?.description || t('chat.welcomeDesc') }}</p>
                </div>
            </div>

            <div class="flex shrink-0 items-center gap-2">
                <UButton
                    color="neutral"
                    variant="outline"
                    v-if="chat?.messages?.length"
                    type="button"
                    class="px-2.5 py-1.5"
                    :title="t('chat.exportMarkdown')"
                    @click="exportMarkdown"
                >
                    <span>📥</span>
                    <span class="hidden sm:inline">{{ t('chat.exportMarkdown') }}</span>
                </UButton>
                <UButton
                    color="neutral"
                    variant="ghost"
                    type="button"
                    class="px-2.5 py-1.5"
                    :title="t('chat.newChat')"
                    @click="emit('update:conversationId', null)"
                >
                    ＋
                </UButton>
            </div>
        </div>

        <!-- 对话页宣传栏（管理端可投放 chat / global 位置） -->
        <div v-if="bulletinPosition" class="px-4 pt-3">
            <BulletinBanner :position="bulletinPosition" />
        </div>

        <!-- 消息列表与冷启动卡片 -->
        <div ref="scrollRef" class="flex-1 space-y-4 overflow-y-auto p-4 sm:p-6" style="background-color: var(--app-surface-fill-light)" @scroll="onScroll">
            <template v-if="chat && chat.messages.length > 0">
                <ChatMessage v-for="m in chat.messages" :key="m.id" :message="m" />
                <div v-if="chat.status === 'submitted'" class="app-text-faint flex items-center gap-2 py-2 text-xs">
                    <span class="inline-block animate-spin">🌀</span>
                    <span>{{ t('chat.thinking') }}</span>
                </div>

                <!-- 错误或配额耗尽处理 -->
                <div
                    v-if="chat.error"
                    class="rounded-2xl border p-4 text-xs"
                    :class="isQuotaExceeded ? 'app-border-brand-soft app-bg-brand-soft' : 'app-bg-danger-soft app-border-danger-soft app-text-danger'"
                >
                    <template v-if="isQuotaExceeded">
                        <div class="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                            <div class="flex items-center gap-2.5">
                                <span class="text-2xl">👑</span>
                                <div>
                                    <p class="text-sm font-bold">{{ t('chat.quotaExceeded') }}</p>
                                    <p class="mt-0.5 text-xs opacity-80">{{ t('billing.subtitle') }}</p>
                                </div>
                            </div>
                            <Link
                                to="/pricing"
                                class="app-bg-brand app-text-on-brand inline-flex items-center justify-center gap-1 rounded-xl border border-transparent px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap shadow-sm transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-55"
                            >
                                {{ t('chat.upgradeNow') }}
                            </Link>
                        </div>
                    </template>
                    <template v-else>
                        <div class="flex items-center justify-between">
                            <span>{{ errorText }}</span>
                            <button class="font-bold underline" @click="handleRegenerate">{{ t('common.retry') }}</button>
                        </div>
                    </template>
                </div>
            </template>

            <!-- 冷启动空状态：未选智能体时先选人，否则展示欢迎卡片与引导提示词 -->
            <div v-else class="flex h-full flex-col items-center justify-center py-10 text-center">
                <template v-if="props.agentId">
                    <div class="app-border-brand-soft app-bg-brand-soft inline-flex h-16 w-16 items-center justify-center rounded-3xl border text-3xl">🤖</div>
                    <h3 class="mt-3 text-base font-bold">{{ t('chat.pickAgentTitle') }}</h3>
                    <p class="app-text-faint mt-1 max-w-sm text-xs">{{ t('chat.pickAgentDesc') }}</p>
                    <UButton color="primary" variant="solid" v-if="switchable" type="button" class="mt-5" @click="openAgentPicker">
                        {{ t('chat.selectAgent') }}
                    </UButton>
                </template>
                <template v-else>
                    <div class="app-border-brand-soft app-bg-brand-soft inline-flex h-16 w-16 items-center justify-center rounded-3xl border text-3xl">
                        {{ agentEmoji }}
                    </div>
                    <h3 class="mt-3 text-base font-bold">{{ t('chat.welcomeTitle') }} · {{ agentName }}</h3>
                    <p class="app-text-faint mt-1 max-w-sm text-xs">
                        {{ agent?.description || currentSummary?.description || t('chat.welcomeDesc') }}
                    </p>

                    <div class="mt-6 flex w-full max-w-md flex-col gap-2.5">
                        <div
                            v-for="prompt in starterPrompts"
                            :key="prompt"
                            class="app-border-line app-bg-surface group flex items-center justify-between rounded-2xl border px-4 py-3 text-left text-xs shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
                        >
                            <button type="button" class="app-text-soft flex-1 text-left" @click="handleSubmit(prompt)">
                                {{ prompt }}
                            </button>
                            <button
                                type="button"
                                class="app-hover-reveal app-text-faint app-hover-text-brand ml-2 block shrink-0 rounded p-1 text-xs"
                                :title="t('chat.usePrompt')"
                                :aria-label="t('chat.usePrompt')"
                                @click="fillPrompt(prompt)"
                            >
                                ✏️
                            </button>
                        </div>
                    </div>
                </template>
            </div>
        </div>

        <!-- 回到底部悬浮微按钮 -->
        <div v-if="showScrollBottom" class="absolute right-6 bottom-24 z-20 transition-all duration-200">
            <button
                type="button"
                class="app-bg-brand app-hover-bg-brand-strong app-text-on-brand flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold shadow-md transition-transform active:scale-95"
                @click="scrollToBottom"
            >
                <span>↓ {{ t('chat.scrollToBottom') }}</span>
                <span v-if="hasNewMessage" class="app-bg-warning flex h-2 w-2 animate-ping rounded-full" />
            </button>
        </div>

        <!-- 发送前本地错误（建会话失败）与会话历史加载失败：不渲染就会被误当成空会话 -->
        <UAlert color="error" variant="soft" v-if="submitError || loadError"
            ><template #description
                ><div class="flex items-center justify-between gap-3">
                    <span>{{ submitError || loadError }}</span>
                    <button
                        v-if="loadError && !submitError && failedConversationId"
                        type="button"
                        class="font-bold underline"
                        @click="loadConversation(failedConversationId)"
                    >
                        {{ t('common.retry') }}
                    </button>
                </div></template
            ></UAlert
        >

        <!-- 输入栏 -->
        <form
            class="p-3.5"
            style="border-top: 1px solid var(--app-border-color-subtle); background-color: var(--app-surface)"
            @submit.prevent="() => handleSubmit()"
        >
            <!-- 待发送附件 -->
            <div v-if="pendingAttachments.length" class="mb-2 flex flex-wrap gap-2">
                <UBadge color="neutral" variant="soft" size="xs" v-for="a in pendingAttachments" :key="a.id" class="max-w-[14rem] rounded-full py-1">
                    <AppIcon :name="a.isImage ? 'file-image-outline' : 'file-outline'" :size="13" />
                    <span class="truncate">{{ a.filename }}</span>
                    <span class="app-text-faint app-text-xxs">{{ formatBytes(a.size) }}</span>
                    <button type="button" class="app-text-faint app-hover-text-strong -m-1 p-1.5" :title="t('common.delete')" @click="removePending(a.id)">
                        ✕
                    </button>
                </UBadge>
            </div>
            <UAlert color="error" variant="soft" v-if="attachError" class="mb-2" :ui="{ description: 'text-xs' }"
                ><template #description>{{ attachError }}</template></UAlert
            >

            <div class="relative flex items-center gap-2.5">
                <!-- 附件入口：选择已有附件或直接上传 -->
                <UButton
                    color="neutral"
                    variant="ghost"
                    square
                    type="button"
                    class="shrink-0"
                    :title="t('chat.attach')"
                    :disabled="uploadingInChat"
                    @click="openAttachPicker"
                >
                    <AppIcon name="paperclip" :size="18" />
                </UButton>
                <input ref="chatFileInput" type="file" class="hidden" @change="onChatFileChange" />

                <div class="relative flex-1">
                    <UInput
                        size="sm"
                        v-model="input"
                        :placeholder="t('chat.inputPlaceholder')"
                        :aria-label="t('chat.inputPlaceholder')"
                        class="w-full"
                        :ui="{ base: 'pr-8' }"
                        @keydown="onInputKeydown"
                    />
                    <button
                        v-if="input"
                        type="button"
                        class="app-text-faint app-hover-text-strong absolute top-1/2 right-1.5 -translate-y-1/2 p-1.5 text-xs"
                        :title="t('chat.clearInput')"
                        @click="input = ''"
                    >
                        ✕
                    </button>
                </div>
                <UButton
                    color="neutral"
                    variant="outline"
                    v-if="chat?.status === 'streaming' || chat?.status === 'submitted'"
                    type="button"
                    @click="chat?.stop()"
                >
                    {{ t('chat.stop') }}
                </UButton>
                <UButton color="primary" variant="solid" v-else type="submit" class="px-6" :disabled="submitting">
                    {{ t('chat.send') }}
                </UButton>
            </div>
            <div class="app-text-faint mt-1.5 flex items-center justify-between px-1 text-xs select-none">
                <span>💡 {{ t('chat.shortcutHint') }}</span>
                <span v-if="input.length > 0">{{ t('chat.charCount', { n: input.length }) }}</span>
            </div>
        </form>

        <!-- 附件选择弹层：列最近上传的附件，也可直接上传新文件 -->
        <UModal v-model:open="attachPickerOpen" :title="t('chat.attach')">
            <template #body>
                <div class="flex gap-2">
                    <UButton color="neutral" variant="outline" type="button" :disabled="uploadingInChat" @click="chatFileInput?.click()">
                        <AppIcon name="tray-arrow-up" :size="14" />
                        <span>{{ uploadingInChat ? t('attachments.uploading') : t('chat.uploadAndAttach') }}</span>
                    </UButton>
                    <Link
                        to="/attachments"
                        class="app-text-soft app-hover-bg-surface-3 app-hover-text-strong inline-flex items-center justify-center gap-1 rounded-xl border border-transparent px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap transition-colors"
                        >{{ t('attachments.title') }} →</Link
                    >
                </div>

                <div v-if="attachLoading" class="mt-3 space-y-2">
                    <USkeleton v-for="i in 3" :key="i" class="h-10" />
                </div>
                <div v-else-if="attachOptions.length" class="mt-3 max-h-72 space-y-2 overflow-y-auto">
                    <button
                        v-for="item in attachOptions"
                        :key="item.id"
                        type="button"
                        class="app-border-line app-bg-surface flex w-full items-center gap-3 rounded-2xl border p-2.5 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
                        @click="pickAttachment(item)"
                    >
                        <span class="app-bg-surface-3 flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg">
                            <img
                                v-if="item.isImage && item.url"
                                :src="item.url"
                                :alt="item.filename"
                                loading="lazy"
                                decoding="async"
                                class="h-full w-full object-cover"
                            />
                            <AppIcon v-else :name="'file-outline'" :size="16" />
                        </span>
                        <span class="min-w-0 flex-1">
                            <span class="block truncate text-xs font-bold">{{ item.filename }}</span>
                            <span class="app-text-faint app-text-xxs">{{ formatBytes(item.size) }}</span>
                        </span>
                        <UBadge
                            color="success"
                            variant="soft"
                            size="sm"
                            v-if="pendingAttachments.some((a) => a.id === item.id)"
                            class="app-text-xxs shrink-0 rounded-full"
                        >
                            {{ t('common.confirm') }}
                        </UBadge>
                    </button>
                </div>
                <p v-else class="app-text-faint mt-3 py-8 text-center text-xs">{{ t('attachments.empty') }}</p>
            </template>
        </UModal>

        <!-- 智能体选择弹层（首页）：切换即开一段新对话 -->
        <UModal v-model:open="agentPickerOpen" :title="t('chat.selectAgent')">
            <template #body>
                <UInput size="sm" v-model="agentSearch" :aria-label="t('chat.searchAgent')" :placeholder="t('chat.searchAgent')" />

                <div v-if="filteredAgentOptions.length" class="mt-3 max-h-80 space-y-2 overflow-y-auto">
                    <button
                        v-for="item in filteredAgentOptions"
                        :key="item.id"
                        type="button"
                        class="app-border-line app-bg-surface flex w-full items-center gap-3 rounded-2xl border p-2.5 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
                        :class="item.id === agentId ? 'app-ring-brand' : ''"
                        @click="selectAgent(item.id)"
                    >
                        <span
                            class="app-border-brand-soft app-bg-brand-soft inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border text-lg"
                            >{{ item.emoji || item.avatar || '🤖' }}</span
                        >
                        <span class="min-w-0 flex-1">
                            <span class="block truncate text-xs font-bold">{{ item.name }}</span>
                            <span class="app-text-faint app-text-xxs block truncate">{{ item.description || t('common.none') }}</span>
                        </span>
                        <UBadge color="success" variant="soft" size="sm" v-if="item.id === agentId" class="app-text-xxs shrink-0 rounded-full">
                            {{ t('common.confirm') }}
                        </UBadge>
                    </button>
                </div>
                <p v-else class="app-text-faint mt-3 py-8 text-center text-xs">{{ t('agents.noAgents') }}</p>
            </template>
        </UModal>
    </section>
</template>
