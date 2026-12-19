<script setup lang="ts">
import { Markdown } from '@comark/vue';
import jsonRender from '@comark/vue/plugins/json-render';
import { secureMarkdownPlugins } from '@commons/markdown-security';
import {
    extractApiError,
    formatBytes,
    formatDate,
    formatDateTime,
    isQuotaError,
    type AgentDetail,
    type AgentSummary,
    type AttachmentRecord,
    type AttachmentsResponse,
    type ChatMessage,
    type ChatPart,
    type ConversationSummary,
} from '@commons/contract';
import { formatConversationMarkdown } from '@commons/markdown-export';
import { ChatClient, fetchServerSentEvents, type UIMessage } from '@tanstack/ai-vue';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonModal, IonSearchbar, IonTitle, IonToolbar } from '@ionic/vue';
import { computed, markRaw, nextTick, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api, apiUrl, getToken } from '../api/auth';
import BulletinBanner from '../components/BulletinBanner.vue';
import { uiComponents } from '../components/json-ui';
import { useDialog } from '../composables/useDialog';
import { useTheme } from '../composables/useTheme';
import { isNativeShell, pickFiles, uploadAttachment } from '../composables/useUpload';
import { renderableMediaUrl } from '../utils/media-url';
import { safeExternalUrl } from '../utils/nav-link';
import PageShell from './PageShell.vue';

const { t, locale } = useI18n();
const { toggleMode } = useTheme();
const { confirmDialog, promptDialog, toast } = useDialog();
const route = useRoute();
const router = useRouter();
// /chat/A → /chat/B 的 SPA 跳转复用本组件（setup 不重跑），agentId 必须是响应式的
const agentId = ref(route.params.agentId as string);

const agentInfo = ref<AgentDetail | null>(null);
const chat = shallowRef<OwnedChatState | null>(null);
const input = ref('');
const conversationId = ref<string | null>(null);
const conversations = ref<ConversationSummary[]>([]);
const convModalOpen = ref(false);
const sending = ref(false);
const loadError = ref('');
/**
 * 组件卸载标记：onUnmounted 之后仍在途的异步续体（建会话、解析附件、拉取会话、发送、上传）
 * 发现已卸载就直接返回，不再写状态或继续发送。chatToken 只覆盖「会话被换掉」，覆盖不了卸载。
 */
let unmounted = false;

/** 可切换智能体列表：切换走路由参数变化由 watch(route.params.agentId) 触发 initForAgent() */
const agents = ref<AgentSummary[]>([]);
const agentModalOpen = ref(false);
const agentSearch = ref('');
const agentsLoading = ref(false);
const agentsError = ref('');
const switchable = computed(() => agents.value.length > 1);
const filteredAgents = computed(() => {
    const q = agentSearch.value.trim().toLowerCase();
    if (!q) return agents.value;
    return agents.value.filter((item) => item.name.toLowerCase().includes(q) || item.description?.toLowerCase().includes(q));
});

async function loadAgentOptions() {
    agentsLoading.value = true;
    agentsError.value = '';
    try {
        const list = await api<AgentSummary[]>('/api/agents');
        if (unmounted) return;
        agents.value = list;
    } catch (e) {
        if (unmounted) return;
        agents.value = [];
        agentsError.value = extractApiError(e, t('common.error'));
    } finally {
        if (!unmounted) agentsLoading.value = false;
    }
}

function openAgentPicker() {
    agentModalOpen.value = true;
    agentSearch.value = '';
    if (!agents.value.length && !agentsLoading.value) void loadAgentOptions();
}

function selectAgent(id: string) {
    agentModalOpen.value = false;
    agentSearch.value = '';
    if (id === agentId.value) return;
    void router.replace({ name: 'Chat', params: { agentId: id } });
}

/** 待发送附件：发送一经提交就和输入框一起清空（用户消息已乐观追加进会话，保留反而会让重发变成重复投递）；提交前的解析/上传失败则保留，避免用户重选 */
const pendingAttachments = ref<AttachmentRecord[]>([]);
const attachPickerOpen = ref(false);
const attachOptions = ref<AttachmentRecord[]>([]);
const attachLoading = ref(false);
const attachError = ref('');
const attachUploading = ref(false);
const nativeShell = isNativeShell();
/** 附件图片大图预览 */
const previewImage = ref('');

const starterPrompts = computed(() => [t('chat.starterPrompts.0'), t('chat.starterPrompts.1'), t('chat.starterPrompts.2')]);

type ChatSegment =
    | { kind: 'text'; value: string }
    | { kind: 'reasoning'; value: string }
    | { kind: 'file'; value: string; url: string; mediaType: string; isImage: boolean; attachmentId?: string };

/**
 * 私有桶的历史消息里存的是站内相对地址 `/api/attachments/{id}/raw`，原生壳两处都不成立：
 * 相对路径会解析到 capacitor://localhost，而 `<img>`/`<a>` 也带不上 Bearer。
 * 这里按附件 id 换取服务端预签名地址；换不到就退回绝对化的站内地址（浏览器带 cookie 仍可读）。
 */
const mediaUrls = ref(new Map<string, string>());
const mediaPending = new Set<string>();

function attachmentIdOf(url: string): string | null {
    return /^\/api\/attachments\/([^/]+)\/raw$/.exec(url)?.[1] ?? null;
}

async function resolveMedia(id: string) {
    if (mediaUrls.value.has(id) || mediaPending.has(id)) return;
    mediaPending.add(id);
    try {
        // 附件 id 来自消息 part（模型/历史内容可控），不编进单段就会让
        // `..%2F..%2Fapi%2Fadmin` 这类取值把请求改写到别的路径上
        const res = await api<{ url?: string }>(`/api/attachments/${encodeURIComponent(id)}/url`);
        if (res.url && !unmounted) mediaUrls.value.set(id, res.url);
    } catch {
        // 换不到预签名地址时维持站内路径，不额外打扰用户
    } finally {
        mediaPending.delete(id);
    }
}

function mediaUrl(seg: Extract<ChatSegment, { kind: 'file' }>): string {
    const id = seg.attachmentId ?? attachmentIdOf(seg.url);
    const presigned = id ? mediaUrls.value.get(id) : undefined;
    if (presigned) return presigned;
    // 兜底只放行附件 raw 地址：seg.url 来自模型/历史可控的消息 part，未校验就交给 apiUrl
    // 会让原生壳带着用户凭证去 GET 任意同源路径（如 /api/admin/...）。形状不符则不渲染该段。
    return attachmentIdOf(seg.url) ? apiUrl(seg.url) : '';
}

type FileSegment = Extract<ChatSegment, { kind: 'file' }>;

/**
 * 媒体负缓存（按附件标识）。图片加载失败后 <img> 的 src 不会变，但每次重渲染都会重新触发一次加载，
 * 预签名地址过期或网络不通时就是「越失败越请求」；记入后直接显示占位。buildChat（切换会话的汇聚点）里清空。
 */
const failedMedia = ref(new Set<string>());

function mediaKey(seg: FileSegment): string {
    return seg.attachmentId ?? attachmentIdOf(seg.url) ?? seg.url;
}

function isMediaFailed(seg: FileSegment): boolean {
    return failedMedia.value.has(mediaKey(seg));
}

function markMediaFailed(seg: FileSegment): void {
    failedMedia.value.add(mediaKey(seg));
    // 预签名地址会过期：换掉缓存，下次进入会话（负缓存已清空）时重新换取
    const id = seg.attachmentId ?? attachmentIdOf(seg.url);
    if (id) mediaUrls.value.delete(id);
}

const asText = (v: unknown) => (typeof v === 'string' ? v : '');

/** UIMessage 的 part 字段在不同版本/来源间结构不稳，统一按 unknown 读取 */
type LooseMessagePart = {
    type?: unknown;
    content?: unknown;
    source?: { type?: unknown; value?: unknown; mimeType?: unknown };
    name?: unknown;
    state?: unknown;
    metadata?: { filename?: unknown; attachmentId?: unknown };
};

const segmentsOf = (message: UIMessage): ChatSegment[] => {
    const out: ChatSegment[] = [];
    for (const rawPart of message.parts ?? []) {
        const part = rawPart as unknown as LooseMessagePart;
        const type = typeof part.type === 'string' ? part.type : '';
        if (type === 'text') {
            const text = asText(part.content);
            if (text.trim()) out.push({ kind: 'text', value: text });
        } else if (type === 'thinking') {
            const rText = asText(part.content);
            if (rText.trim()) {
                out.push({ kind: 'reasoning', value: rText });
            }
        } else if (type === 'image' || type === 'document' || type === 'audio' || type === 'video') {
            const url = asText(part.source?.value);
            if (!url) continue;
            const mediaType =
                typeof part.source?.mimeType === 'string' && part.source.mimeType
                    ? part.source.mimeType
                    : type === 'image'
                      ? 'image/*'
                      : 'application/octet-stream';
            out.push({
                kind: 'file',
                value: typeof part.metadata?.filename === 'string' && part.metadata.filename ? part.metadata.filename : t('chat.attachedFile'),
                url,
                mediaType,
                isImage: mediaType.startsWith('image/') || type === 'image',
                attachmentId: typeof part.metadata?.attachmentId === 'string' ? part.metadata.attachmentId : undefined,
            });
        }
    }
    return out;
};

/** 提取本轮调用的工具名（去重），用于气泡顶部的工具标记 */
const toolNamesOf = (message: UIMessage) =>
    [
        ...new Set(
            (message.parts ?? [])
                .map((part) => {
                    const raw = part as unknown as LooseMessagePart;
                    return raw.type === 'tool-call' && typeof raw.name === 'string' && raw.name ? raw.name : '';
                })
                .filter((name) => name.length > 0),
        ),
    ] as string[];

// security 插件移除原始 HTML 中的危险标签（聊天文本来自用户与模型输出，不可信）；
// json-render 插件把 Markdown 中的 ```json-render 代码块渲染成生成式 UI 组件
const plugins = secureMarkdownPlugins(jsonRender());

const segments = computed(() =>
    chat.value ? chat.value.messages.map((m: UIMessage) => ({ m, segs: segmentsOf(m), tools: toolNamesOf(m), isUser: m.role === 'user' })) : [],
);

// 不在渲染函数里发请求：消息列表变化后统一把站内附件地址换成预签名地址
watch(
    segments,
    (list) => {
        for (const item of list) {
            for (const seg of item.segs) {
                if (seg.kind !== 'file') continue;
                const id = seg.attachmentId ?? attachmentIdOf(seg.url);
                if (id) void resolveMedia(id);
            }
        }
    },
    { immediate: true },
);

const isQuotaExceeded = computed(() => isQuotaError(chat.value?.error));
const errorText = computed(() =>
    extractApiError(chat.value?.error, t('common.error'), {
        unauthorized: t('common.errorUnauthorized'),
        quotaExceeded: t('common.errorQuotaExceeded'),
        rateLimited: t('common.errorRateLimited'),
    }),
);

/**
 * Mobile 端 TanStack ChatClient 响应式包装。
 *
 * `__convId` 与 Web 端同语义：标记实例归属的会话 id，供 handleSubmit 的发送前归属比对。
 * `client` 保留原始 ChatClient 引用。
 */
type OwnedChatState = {
    readonly __convId: string | null;
    messages: ReadonlyArray<UIMessage>;
    status: 'ready' | 'submitted' | 'streaming' | 'error';
    error: Error | undefined;
    stop: () => void;
    reload: () => Promise<void>;
    send: (content: string | { content: ChatPart[] }) => Promise<void>;
    dispose: () => void;
};

function buildChat(convId: string | null, history: UIMessage[] = []): OwnedChatState {
    // 草稿 / 新会话 / 历史会话都经这里换 Chat 实例：换会话就清掉媒体负缓存，重新给图片一次加载机会
    failedMedia.value = new Set();
    const client = new ChatClient({
        threadId: convId ?? `draft-${crypto.randomUUID()}`,
        ...(history.length ? { initialMessages: history } : {}),
        connection: fetchServerSentEvents(apiUrl('/api/chat'), () => {
            const token = getToken();
            const requestHeaders: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
            const wrappedFetch: typeof fetch = async (resource, init) => {
                const response = await fetch(resource, init);
                if (response.ok) return response;
                let payload: unknown = null;
                try {
                    payload = await response.clone().json();
                } catch {
                    payload = null;
                }
                const statusMessage = extractApiError({ data: payload, status: response.status }, '', {});
                return new Response(
                    `data: ${JSON.stringify({
                        type: 'RUN_ERROR',
                        message: statusMessage || `HTTP ${response.status}`,
                        status: response.status,
                        timestamp: Date.now(),
                    })}\n\n`,
                    { status: 200, headers: { 'content-type': 'text/event-stream; charset=utf-8' } },
                );
            };
            return {
                headers: requestHeaders,
                body: { agentId: agentId.value, conversationId: convId ?? undefined },
                fetchClient: wrappedFetch,
                credentials: 'include',
            };
        }),
    });
    const raw = markRaw(client);
    let unsub: (() => void) | null = null;
    const state = reactive<OwnedChatState>({
        __convId: convId,
        messages: [],
        status: 'ready',
        error: undefined,
        stop: () => raw.stop(),
        reload: () => raw.reload(),
        send: (content) => raw.sendMessage(content as unknown as Parameters<ChatClient['sendMessage']>[0]),
        dispose: () => {
            unsub?.();
            raw.detach();
            raw.dispose();
        },
    });
    const apply = () => {
        const snapshot = raw.getSnapshot();
        state.messages = snapshot.messages;
        state.status = snapshot.status;
        state.error = snapshot.error;
    };
    unsub = raw.subscribeSnapshot(apply);
    apply();
    raw.attach();
    return state;
}

async function loadAgentInfo() {
    const token = chatToken;
    try {
        const info = await api<AgentDetail>(`/api/agents/${encodeURIComponent(agentId.value)}`);
        if (token !== chatToken) return;
        agentInfo.value = info;
    } catch (e) {
        if (token !== chatToken) return;
        loadError.value = extractApiError(e, t('common.error'));
    }
}

/** 加载会话列表；返回是否成功，失败不弹出错误只由调用方决定如何呈现（发送后的静默刷新不该打扰） */
async function loadConversations(): Promise<boolean> {
    if (unmounted) return false;
    const token = chatToken;
    try {
        const list = await api<ConversationSummary[]>(`/api/conversations?agentId=${encodeURIComponent(agentId.value)}`);
        if (token === chatToken) conversations.value = list;
        return true;
    } catch {
        // 失败时保留已加载的列表：清空会让头部计数失真为 0、弹层里已有的会话凭空消失
        return false;
    }
}

/**
 * 快速切换会话时的过期响应护栏：迟到的响应不得覆盖用户当前选中的会话。
 * onUnmounted 同样会递增它，让所有以它为准的续体在卸载后一并失效。
 */
let chatToken = 0;

/** 释放旧实例：先停流再 detach/dispose，避免旧 SSE 继续消费 */
function disposeChat(instance: OwnedChatState | null) {
    if (!instance) return;
    try {
        instance.stop();
    } catch {
        // 已结束
    }
    instance.dispose();
}

async function switchConversation(conv: ConversationSummary) {
    if (unmounted) return;
    const token = ++chatToken;
    // 换掉旧 Chat 前先停掉在途流：否则旧会话的流会继续消费响应并写回已被替换的对象
    disposeChat(chat.value);
    chat.value = null;
    conversationId.value = conv.id;
    try {
        const res = await api<{ messages: ChatMessage[] }>(`/api/conversations/${encodeURIComponent(conv.id)}`);
        if (token !== chatToken) return;
        chat.value = buildChat(
            conv.id,
            (res.messages ?? []).map((message) => ({
                id: message.id,
                role: message.role,
                parts: (Array.isArray(message.parts) ? message.parts : []) as UIMessage['parts'],
            })),
        );
        // 成功切到另一条会话要清掉上一次的历史加载错误，否则错误横幅会残留到新会话
        loadError.value = '';
    } catch (e) {
        if (token !== chatToken) return;
        chat.value = buildChat(conv.id);
        // 历史拉不到也要说明：否则界面只剩一个空会话，会被读成「这个会话没有消息」
        loadError.value = extractApiError(e, t('chat.historyLoadFailed'));
    }
    convModalOpen.value = false;
}

/**
 * 复位成纯本地的新会话（与 Web 端 ChatPane 语义对齐：不预建空会话，首次发送才 POST 建会话）。
 * chatToken 自增让在途的历史响应作废，避免切回草稿时被迟到响应回填。
 */
function resetToDraft() {
    ++chatToken;
    disposeChat(chat.value);
    conversationId.value = null;
    chat.value = buildChat(null);
    loadError.value = '';
    convModalOpen.value = false;
}

async function startNewConversation() {
    if (unmounted) return;
    const token = ++chatToken;
    disposeChat(chat.value);
    chat.value = null;
    try {
        const res = await api<{ id: string }>('/api/conversations', {
            method: 'POST',
            body: JSON.stringify({ agentId: agentId.value }),
        });
        if (token !== chatToken) return;
        conversationId.value = res.id;
        chat.value = buildChat(res.id);
        await loadConversations();
    } catch (e) {
        if (token !== chatToken) return;
        loadError.value = extractApiError(e, t('common.error'));
    }
    convModalOpen.value = false;
}

async function deleteConv(id: string, event: Event) {
    event.stopPropagation();
    if (!(await confirmDialog(t('chat.deleteConfirm')))) return;
    // 确认框打开期间页面可能已卸载：不再继续刷新列表 / 切换会话
    if (unmounted) return;
    try {
        await api(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (unmounted) return;
        await loadConversations();
        if (conversationId.value === id) {
            if (conversations.value.length > 0) {
                await switchConversation(conversations.value[0]!);
            } else {
                resetToDraft();
            }
        }
    } catch (e) {
        if (!unmounted) toast(extractApiError(e, t('common.error')));
    }
}

async function renameConv(conv: ConversationSummary, event: Event) {
    event.stopPropagation();
    const title = await promptDialog(t('chat.renameConversation'), conv.title ?? '', t('chat.renamePlaceholder'));
    // 输入框关闭期间页面可能已卸载：不再提交重命名
    if (unmounted) return;
    if (!title || title === conv.title) return;
    try {
        const updated = await api<{ title?: string }>(`/api/conversations/${encodeURIComponent(conv.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ title }),
        });
        if (unmounted) return;
        const nextTitle = typeof updated?.title === 'string' && updated.title ? updated.title : title;
        conversations.value = conversations.value.map((item) =>
            item.id === conv.id ? { ...item, title: nextTitle, updatedAt: new Date().toISOString() } : item,
        );
        if (!unmounted) toast(t('profile.saved'));
    } catch (e) {
        if (!unmounted) toast(extractApiError(e, t('common.error')));
    }
}

/** IonContent 实例（scrollToBottom 方法由 Ionic 组件提供） */
interface IonContentHandle {
    $el?: { scrollToBottom?: (duration?: number) => void };
    scrollToBottom?: (duration?: number) => void;
}
const contentRef = ref<IonContentHandle | null>(null);
const showScrollBottom = ref(false);
const hasNewMessage = ref(false);
const copiedId = ref<string | null>(null);
const copyFailedId = ref<string | null>(null);
/** 「已复制」提示的复位定时器：页面卸载时清理，避免销毁后写状态（AGENTS 定时器约定） */
let copiedTimer: ReturnType<typeof setTimeout> | null = null;
onUnmounted(() => {
    if (copiedTimer) clearTimeout(copiedTimer);
    // 先立卸载标记并作废在途代次，再释放 Chat：此后返回的异步续体一律直接返回，
    // 不会把消息发进已销毁的会话，也不会再 buildChat 留下一个无人回收的实例
    unmounted = true;
    chatToken += 1;
    // 卸载同样要停在途流：否则离开页面后旧 Chat 仍在消费响应且无法被回收
    disposeChat(chat.value);
    chat.value = null;
});

function onScroll(event: Event) {
    const detail = (event as CustomEvent<{ scrollTop?: unknown }>).detail;
    if (detail && typeof detail.scrollTop === 'number') {
        showScrollBottom.value = detail.scrollTop > 260;
        if (!showScrollBottom.value) {
            hasNewMessage.value = false;
        }
    }
}

function scrollToBottom() {
    const handle = contentRef.value;
    const scrollToBottomFn = handle?.$el?.scrollToBottom ?? handle?.scrollToBottom;
    if (scrollToBottomFn) {
        scrollToBottomFn.call(handle?.$el ?? handle, 300);
    }
    showScrollBottom.value = false;
    hasNewMessage.value = false;
}

function fillPrompt(prompt: string) {
    input.value = prompt;
}

/** 复制结果的短暂反馈（成功/失败共用一个定时器，1.8 秒后复位） */
function flashCopy(id: string, ok: boolean) {
    copiedId.value = ok ? id : null;
    copyFailedId.value = ok ? null : id;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
        copiedId.value = null;
        copyFailedId.value = null;
    }, 1800);
}

async function copyMessage(m: UIMessage) {
    const texts: string[] = [];
    for (const rawPart of m.parts ?? []) {
        const p = rawPart as unknown as LooseMessagePart;
        if (p.type === 'text') {
            const text = asText(p.content);
            if (text) texts.push(text);
        }
    }
    const content = texts.join('\n');
    if (!content) return;
    try {
        await navigator.clipboard.writeText(content);
        // 剪贴板写入期间页面可能已卸载：不再写「已复制」状态，也不必再起复位定时器
        if (unmounted) return;
        flashCopy(m.id, true);
    } catch {
        // 原生 WebView 里 clipboard 可能因权限或非安全上下文直接 reject。
        // 静默吞掉的界面表现是「点了完全没反应」，用户只会反复点，所以失败也要回一声。
        if (unmounted) return;
        flashCopy(m.id, false);
    }
}

/** 首载与切智能体共用：复位到草稿态 → 拉新智能体的详情与会话列表 → 进入最新会话或保持草稿 */
async function initForAgent() {
    resetToDraft();
    const token = chatToken;
    pendingAttachments.value = [];
    agentInfo.value = null;
    // 会话列表必须一起清空：loadConversations 是新智能体的，但 Promise.all 返回前弹层里
    // 列出的还是上一个智能体的会话，点进去就会带着旧 conversationId 发消息
    // （头部计数同样在说谎）。服务端现在会拒 400，但入口不该存在。
    conversations.value = [];
    const [convOk] = await Promise.all([loadConversations(), loadAgentInfo()]);
    if (token !== chatToken) return; // 更新的初始化已开始，迟到结果不再续跑
    if (conversations.value.length > 0) {
        await switchConversation(conversations.value[0]!);
    } else {
        // 不预建空会话：首次发送才落库（与 Web ChatPane 同语义）。列表拉取失败时也只是空草稿，不再往库里塞垃圾会话
        resetToDraft();
        if (!convOk && !loadError.value) loadError.value = t('common.loadFailed');
    }
}

onMounted(() => {
    void initForAgent();
    void loadAgentOptions();
});

// /chat/A → /chat/B 的 SPA 跳转复用本组件（router-outlet 无 :key，setup 不会重跑）：参数变化时整体重载
watch(
    () => route.params.agentId,
    (next) => {
        if (typeof next !== 'string' || !next || next === agentId.value) return;
        agentId.value = next;
        void initForAgent();
    },
);

watch(
    () => chat.value?.messages.length,
    () => {
        if (showScrollBottom.value) {
            hasNewMessage.value = true;
        } else {
            nextTick(() => scrollToBottom());
        }
    },
);

/**
 * 把待发送附件解析成 TanStack AI 媒体 parts（与 Web 端 resolveChatParts 同语义）。
 * 优先走服务端 chat-parts（私有桶回稳定站内路径、公开桶回公共地址）；
 * 接口异常或空返回时回退站内 /raw 路径——虽不如服务端权威，但不会写入会过期的签名地址。
 */
async function resolveChatParts(items: AttachmentRecord[]): Promise<ChatPart[]> {
    if (!items.length) return [];
    try {
        const res = await api<{ parts: ChatPart[] }>('/api/attachments/chat-parts', {
            method: 'POST',
            body: JSON.stringify({ ids: items.map((a) => a.id) }),
        });
        if (res.parts?.length) return res.parts;
    } catch {
        // 失败静默回退，不让附件解析阻塞发送
    }
    return items.map((item) => {
        const mediaType = item.mimeType || 'application/octet-stream';
        return {
            type: mediaType.startsWith('image/') ? ('image' as const) : ('document' as const),
            source: {
                type: 'url' as const,
                value: `/api/attachments/${encodeURIComponent(item.id)}/raw`,
                mimeType: mediaType,
            },
            metadata: { filename: item.filename, attachmentId: item.id },
        };
    });
}

/**
 * 错误横幅上的「重试」直接调 ChatClient.reload，绕开了 handleSubmit 的 sending 护栏，
 * 所以自己要把同样的门补上：活动流期间连点会并发发出第二个 /api/chat，两条流交错写同一个
 * Chat 实例、额度多扣一次，而 stop() 只切得断最后那一条。
 */
function handleRegenerate() {
    const current = chat.value;
    if (sending.value || !current || current.status === 'streaming' || current.status === 'submitted') return;
    void current.reload();
}

/**
 * 输入框的 Enter 提交：中文输入法确认候选词时也会发 keyup.enter，
 * 组词期间（isComposing / keyCode 229）直接忽略，否则刚上屏的内容会被当场发出去。
 */
function onInputEnter(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229) return;
    void handleSubmit();
}

async function handleSubmit(overrideText?: string) {
    const text = (overrideText ?? input.value).trim();
    // 允许只发附件（无文字）
    if (!text && !pendingAttachments.value.length) return;
    // 建会话与附件解析都要 await：在途标记必须先置，否则期间连点会建出两个会话
    if (sending.value) return;
    sending.value = true;
    loadError.value = '';
    try {
        if (!conversationId.value || !chat.value) {
            await startNewConversation();
            // 建会话期间页面可能已卸载：不再往下发送
            if (unmounted) return;
            /**
             * 真正的护栏是 conversationId。原先只判 chat.value，而它在 resetToDraft() 里
             * 就已经被 buildChat(null) 置为非空，等于建会话失败也照样往下发：消息带着空的
             * conversationId 出去，服务端每轮另建一个会话，这段对话被静默切成 N 条，
             * 模型读的库内历史随之断裂，界面上却同时显示错误和已发出的消息。
             * 保留输入与附件直接返回，用户不至于白敲一遍。
             */
            if (!conversationId.value || !chat.value) return;
        }

        // 附件必须经服务端解析：私有桶的预签名地址会过期，不能写进消息历史
        const target = chat.value;
        const targetConversationId = conversationId.value;
        const files = await resolveChatParts(pendingAttachments.value);
        // 解析附件期间页面可能已卸载：此时 chat.value 已被置空，显式返回比依赖下方的实例比对更清楚
        if (unmounted) return;
        /**
         * 预检 await 期间用户可以从会话列表切走或开新对话：那两步都会换掉 chat.value
         * 与 conversationId。原样往下发就会把在 A 里敲的消息塞进 B（新实例的 transport 带的是
         * B 的 conversationId），既污染了另一段会话的模型上下文，又白扣一次额度。
         * 第三道比对堵的是相反方向的缝：switchConversation 先把 conversationId 改成 B，
         * 而 chat.value 要等历史请求回来才换——这个窗口里下滑关掉列表弹窗再点发送，
         * 前两道都成立，消息却会从 A 的实例发出去（transport 闭包带的是 A），
         * 紧接着 B 的历史响应到了又把 A 连同这条流一起丢弃：额度已扣、界面毫无痕迹。
         */
        if (chat.value !== target || conversationId.value !== targetConversationId || target.__convId !== targetConversationId) return;

        input.value = '';
        pendingAttachments.value = [];
        const content: string | { content: ChatPart[] } =
            files.length > 0 ? { content: [...(text ? [{ type: 'text' as const, content: text }] : []), ...files] } : text;
        try {
            await target.send(content);
        } catch (e) {
            if (chat.value === target) loadError.value = extractApiError(e, t('common.error'));
        }
        await loadConversations();
        if (!unmounted) nextTick(() => scrollToBottom());
    } catch (e) {
        if (!unmounted) loadError.value = extractApiError(e, t('common.error'));
    } finally {
        sending.value = false;
    }
}

/** 上传并暂存一个待发送附件（移动端复用 useUpload 的选择与进度能力） */
async function attachFromDevice(source: 'file' | 'photo') {
    if (pendingAttachments.value.length >= 5) {
        loadError.value = t('chat.attachLimit');
        return;
    }
    attachError.value = '';
    /**
     * 记下发起时的会话代次：选文件 / 上传可能持续很久，期间用户可以切走会话、删除当前会话或开新对话
     * （它们都会递增 chatToken）。不比对的话，上传完成的附件会被写回已经换掉甚至已删除的会话上下文。
     */
    const token = chatToken;
    try {
        const picked = source === 'photo' ? await pickFiles({ source: 'photo', accept: 'image/*' }) : await pickFiles({ accept: '*/*' });
        const file = picked[0];
        if (!file) return;
        attachUploading.value = true;
        const created = await uploadAttachment(file, 'chat');
        if (unmounted || token !== chatToken) return;
        pendingAttachments.value.push(created);
    } catch (e) {
        if (unmounted || token !== chatToken) return;
        attachError.value = extractApiError(e, t('common.error'));
    } finally {
        attachUploading.value = false;
    }
}

function removePendingAttachment(id: string) {
    pendingAttachments.value = pendingAttachments.value.filter((a) => a.id !== id);
}

/** 打开附件选择器：列出最近上传的附件 */
async function openAttachPicker() {
    attachPickerOpen.value = true;
    attachLoading.value = true;
    attachError.value = '';
    try {
        const res = await api<AttachmentsResponse>('/api/attachments?pageSize=25');
        if (unmounted) return;
        attachOptions.value = res.attachments;
    } catch (e) {
        if (unmounted) return;
        attachError.value = extractApiError(e, t('common.error'));
    } finally {
        if (!unmounted) attachLoading.value = false;
    }
}

function pickAttachment(item: AttachmentRecord) {
    if (pendingAttachments.value.some((a) => a.id === item.id)) {
        attachPickerOpen.value = false;
        return;
    }
    if (pendingAttachments.value.length >= 5) {
        attachError.value = t('chat.attachLimit');
        return;
    }
    pendingAttachments.value.push(item);
    attachPickerOpen.value = false;
}

/** 复制当前会话为 Markdown 文本：与 web 端共用 commons 序列化器，文案按当前语言经 t() 传入 */
async function copyConversationMarkdown() {
    if (!chat.value?.messages?.length) {
        toast(t('chat.noMessages'));
        return;
    }
    const currentConv = conversations.value.find((c) => c.id === conversationId.value);
    const title = currentConv?.title || t('chat.newChat');
    const md = formatConversationMarkdown({
        title,
        agentName: agentInfo.value?.name || t('chat.welcomeTitle'),
        model: agentInfo.value?.model || 'default',
        exportTime: formatDateTime(new Date().toISOString(), locale.value),
        messages: chat.value.messages.map((message) => ({
            id: message.id,
            role: message.role,
            parts: (message.parts ?? []).map((part) => {
                const raw = part as unknown as Record<string, unknown>;
                return { ...raw, type: typeof raw.type === 'string' ? raw.type : '' };
            }),
        })),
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

    try {
        await navigator.clipboard.writeText(md);
        if (!unmounted) toast(t('common.copied'));
    } catch {
        if (!unmounted) toast(t('common.error'));
    }
}
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-buttons slot="start" class="shrink-0">
                    <ion-back-button default-href="/tabs/home" text="" :aria-label="t('common.back')" />
                </ion-buttons>
                <!-- 标题芯片显式约束收缩：Ionic 的 .toolbar-title 自带 nowrap + 省略号，但按钮里是 flex 子项，
                     不给 min-w-0 就按内容宽度撑开，长名称会把 end 侧的操作按钮挤掉 -->
                <ion-title class="min-w-0 text-sm font-black">
                    <button
                        v-if="switchable"
                        type="button"
                        class="inline-flex max-w-full min-w-0 items-center gap-1 align-middle"
                        :title="t('chat.switchAgent')"
                        :aria-label="t('chat.switchAgent')"
                        @click="openAgentPicker"
                    >
                        <span class="shrink-0">{{ agentInfo?.emoji || agentInfo?.avatar || '🤖' }}</span>
                        <span class="min-w-0 truncate">{{ agentInfo?.name || t('nav.chat') }}</span>
                        <span class="app-text-faint shrink-0 text-xs">▾</span>
                    </button>
                    <template v-else>
                        <span class="mr-1">{{ agentInfo?.emoji || agentInfo?.avatar || '🤖' }}</span>
                        {{ agentInfo?.name || t('nav.chat') }}
                    </template>
                </ion-title>
                <div v-if="agentInfo" class="flex flex-wrap items-center gap-1 px-3 pb-1">
                    <ion-chip class="text-xxs">🧩 {{ agentInfo.skills?.length ?? 0 }}</ion-chip>
                    <ion-chip class="text-xxs">🛠️ {{ agentInfo.tools?.length ?? 0 }}</ion-chip>
                    <ion-chip v-if="agentInfo.knowledgeBases?.length" class="text-xxs">📚 {{ agentInfo.knowledgeBases.length }}</ion-chip>
                    <ion-chip v-if="agentInfo.mcpServers?.length" class="text-xxs">🔌 {{ agentInfo.mcpServers.length }}</ion-chip>
                </div>
                <ion-buttons slot="end" class="shrink-0">
                    <ion-button
                        color="medium"
                        fill="clear"
                        type="button"
                        class="px-2"
                        :title="t('chat.toggleTheme')"
                        :aria-label="t('chat.toggleTheme')"
                        @click="toggleMode"
                    >
                        🌓
                    </ion-button>
                    <ion-button
                        color="medium"
                        fill="clear"
                        type="button"
                        class="px-2"
                        :title="t('chat.exportMarkdown')"
                        :aria-label="t('chat.exportMarkdown')"
                        @click="copyConversationMarkdown"
                    >
                        📋
                    </ion-button>
                    <ion-button
                        color="primary"
                        fill="clear"
                        type="button"
                        class="mr-1 px-2.5 [--background:var(--app-primary-color-soft)] [--color:var(--app-primary-color-text)]"
                        :aria-label="t('nav.conversations')"
                        @click="convModalOpen = true"
                    >
                        <span>{{ conversations.length }}</span>
                    </ion-button>
                </ion-buttons>
            </ion-toolbar>
        </ion-header>

        <ion-content ref="contentRef" :scroll-events="true" @ionScroll="onScroll">
            <div class="flex h-full flex-col">
                <!-- 与服务端 position=chat 对齐：管理端选了「对话页」展示位时移动端也要能看到 -->
                <BulletinBanner position="chat" />
                <!-- 消息区 -->
                <div class="flex-1 space-y-3.5 p-3.5">
                    <div
                        v-if="loadError"
                        class="app-bg-danger-soft app-border-danger-soft app-text-danger flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed"
                    >
                        {{ loadError }}
                    </div>

                    <template v-if="chat && chat.messages.length > 0">
                        <div v-for="{ m, segs, tools, isUser } in segments" :key="m.id" :class="['flex', isUser ? 'justify-end' : 'justify-start']">
                            <div :class="['group relative max-w-[88%] px-3.5 py-2.5 text-sm', isUser ? 'app-bubble-user' : 'app-bubble-assistant']">
                                <div v-if="!isUser && tools.length" class="mb-2 flex flex-wrap gap-1.5">
                                    <ion-chip v-for="name in tools" :key="name" class="text-xxs">🔧 {{ name }}</ion-chip>
                                </div>

                                <template v-for="(seg, i) in segs" :key="i">
                                    <div
                                        v-if="seg.kind === 'reasoning'"
                                        class="app-bg-info-soft app-border-info-soft app-text-info my-1 mb-2 flex gap-2 rounded-xl border px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap"
                                    >
                                        💭 {{ seg.value }}
                                    </div>
                                    <!-- 附件：图片可点开大图，其他文件给下载入口；
                                         url 解析不出（非附件 raw 形状且换不到预签名）时整块不渲染 -->
                                    <div v-else-if="seg.kind === 'file' && mediaUrl(seg)" class="my-1 flex flex-wrap gap-2">
                                        <!-- 图片加载失败后走负缓存：直接显示占位，不再随每次重渲染重新请求同一个地址 -->
                                        <button
                                            v-if="seg.isImage && !isMediaFailed(seg)"
                                            type="button"
                                            class="app-border-line overflow-hidden rounded-xl border"
                                            :aria-label="t('attachments.preview')"
                                            @click="previewImage = mediaUrl(seg)"
                                        >
                                            <img :src="mediaUrl(seg)" :alt="seg.value" class="max-h-44 object-cover" @error="markMediaFailed(seg)" />
                                        </button>
                                        <span
                                            v-else-if="seg.isImage"
                                            class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex max-w-[14rem] items-center gap-1 rounded-full border px-2 py-1.5 leading-normal font-semibold"
                                            :title="seg.value"
                                        >
                                            <span class="truncate">🖼️ {{ t('chat.imageLoadFailed') }}</span>
                                        </span>
                                        <a
                                            v-else
                                            :href="safeExternalUrl(mediaUrl(seg)) ?? undefined"
                                            target="_blank"
                                            rel="noopener"
                                            class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex max-w-[14rem] items-center gap-1 rounded-full border px-2 py-1.5 leading-normal font-semibold"
                                            :title="seg.value"
                                        >
                                            <span class="truncate">{{ seg.value }}</span>
                                            <span class="app-text-faint text-xxs">{{ t('chat.downloadFile') }}</span>
                                        </a>
                                    </div>
                                    <!-- 只有文本分段才交给 Markdown：原先的 v-else 会把任何未识别的分段都当文本渲染 -->
                                    <Suspense v-else-if="seg.kind === 'text'">
                                        <Markdown :value="seg.value" :plugins="plugins" :components="uiComponents" class="markdown-body" />
                                        <template #fallback>
                                            <span class="whitespace-pre-wrap">{{ seg.value }}</span>
                                        </template>
                                    </Suspense>
                                </template>

                                <!-- 单条复制操作 -->
                                <button
                                    type="button"
                                    :class="[
                                        'text-xxs mt-1.5 inline-flex items-center gap-1 opacity-70 transition-opacity hover:opacity-100 active:opacity-100',
                                        copyFailedId === m.id ? 'app-text-danger' : '',
                                    ]"
                                    @click="copyMessage(m)"
                                >
                                    <span>
                                        {{
                                            copiedId === m.id
                                                ? '✓ ' + t('common.copied')
                                                : copyFailedId === m.id
                                                  ? '! ' + t('common.copyFailed')
                                                  : '📋 ' + t('common.copy')
                                        }}
                                    </span>
                                </button>
                            </div>
                        </div>
                    </template>

                    <!-- 冷启动引导 -->
                    <div v-else class="flex h-full flex-col items-center justify-center py-10 text-center">
                        <div class="app-border-brand-soft app-bg-brand-soft inline-flex h-16 w-16 items-center justify-center rounded-3xl border text-3xl">
                            {{ agentInfo?.emoji || agentInfo?.avatar || '🤖' }}
                        </div>
                        <h3 class="mt-3 text-base font-bold">{{ t('chat.welcomeTitle') }} · {{ agentInfo?.name || '' }}</h3>
                        <p class="app-text-faint mt-1 max-w-xs text-xs">{{ agentInfo?.description || t('chat.welcomeDesc') }}</p>

                        <div class="mt-6 flex w-full max-w-sm flex-col gap-2.5">
                            <div
                                v-for="prompt in starterPrompts"
                                :key="prompt"
                                class="app-border-line app-bg-surface flex items-center justify-between rounded-2xl border px-3.5 py-2.5 text-left text-xs shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
                            >
                                <button type="button" class="app-text-soft flex-1 text-left" @click="handleSubmit(prompt)">
                                    {{ prompt }}
                                </button>
                                <button
                                    type="button"
                                    class="app-text-faint app-hover-text-brand ml-2 shrink-0 p-1 text-xs"
                                    :title="t('chat.usePrompt')"
                                    :aria-label="t('chat.usePrompt')"
                                    @click="fillPrompt(prompt)"
                                >
                                    ✏️
                                </button>
                            </div>
                        </div>
                    </div>

                    <!-- 等待首条回复：放在消息数分支之外，首轮失败、会话里还没有任何消息时也要能看到「正在等待」 -->
                    <div
                        v-if="chat && (chat.status === 'submitted' || chat.status === 'streaming')"
                        class="app-text-faint flex items-center gap-2 py-2 text-xs"
                    >
                        <span class="inline-block animate-spin" aria-hidden="true">🌀</span>
                        <span>{{ t('chat.thinking') }}</span>
                    </div>

                    <!-- 配额 / 错误：同样放在分支之外——只在「有消息」时渲染的话，首轮失败（会话刚建好、流就出错、
                         还没有任何消息）的界面毫无反馈。纵向排列：子元素的 mt-* 本来就是按纵向间距写的 -->
                    <div
                        v-if="chat?.error"
                        :class="[
                            'flex flex-col gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed',
                            isQuotaExceeded
                                ? 'app-bg-warning-soft app-border-warning-soft app-text-warning'
                                : 'app-bg-danger-soft app-border-danger-soft app-text-danger',
                        ]"
                    >
                        <template v-if="isQuotaExceeded">
                            <p class="text-sm font-bold">👑 {{ t('chat.quotaExceeded') }}</p>
                            <p class="mt-1 text-xs opacity-90">{{ t('billing.subtitle') }}</p>
                            <ion-button color="primary" fill="solid" class="mt-3" @click="router.push('/membership')">{{ t('chat.upgradeNow') }}</ion-button>
                        </template>
                        <template v-else>
                            <p>{{ errorText }}</p>
                            <button type="button" class="mt-2 font-bold underline" @click="handleRegenerate">{{ t('common.retry') }}</button>
                        </template>
                    </div>
                </div>

                <!-- 回到底部悬浮按钮 -->
                <div v-if="showScrollBottom" class="fixed right-4 bottom-20 z-50">
                    <button
                        type="button"
                        class="app-bg-brand flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold shadow-lg transition-transform active:scale-95"
                        @click="scrollToBottom"
                    >
                        <span>↓ {{ t('chat.scrollToBottom') }}</span>
                        <span v-if="hasNewMessage" class="app-bg-warning flex h-2 w-2 animate-ping rounded-full" />
                    </button>
                </div>

                <!-- 输入栏 -->
                <div class="app-bg-surface app-border-line sticky bottom-0 border-t p-3">
                    <!-- 待发送附件 -->
                    <div v-if="pendingAttachments.length" class="mb-2 flex flex-wrap gap-2">
                        <ion-chip v-for="a in pendingAttachments" :key="a.id" class="max-w-[13rem] py-1">
                            <span class="truncate">{{ a.filename }}</span>
                            <span class="app-text-faint text-xxs">{{ formatBytes(a.size) }}</span>
                            <button type="button" class="app-text-faint" :aria-label="t('common.delete')" @click="removePendingAttachment(a.id)">✕</button>
                        </ion-chip>
                    </div>
                    <div
                        v-if="attachError"
                        class="app-bg-danger-soft app-border-danger-soft app-text-danger text-xxs mb-2 flex gap-2 rounded-lg border px-3 py-2 leading-relaxed"
                    >
                        {{ attachError }}
                    </div>

                    <div class="flex items-center gap-2">
                        <!-- 附件入口 -->
                        <ion-button
                            color="medium"
                            fill="clear"
                            type="button"
                            class="h-9 w-9 shrink-0 [--padding-end:0] [--padding-start:0]"
                            :title="t('chat.attach')"
                            :aria-label="t('chat.attach')"
                            :disabled="attachUploading"
                            @click="openAttachPicker"
                        >
                            {{ attachUploading ? '⏳' : '📎' }}
                        </ion-button>
                        <div class="relative flex-1">
                            <input
                                v-model="input"
                                :placeholder="t('chat.inputPlaceholder')"
                                :aria-label="t('chat.inputPlaceholder')"
                                class="app-border-line app-bg-surface app-text-strong w-full rounded-md border px-3 py-2 pr-7 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                                enterkeyhint="send"
                                @keyup.enter="onInputEnter"
                            />
                            <button
                                v-if="input"
                                type="button"
                                class="app-text-faint app-hover-text-strong absolute top-1/2 right-2 -translate-y-1/2 text-xs"
                                :title="t('chat.clearInput')"
                                :aria-label="t('chat.clearInput')"
                                @click="input = ''"
                            >
                                ✕
                            </button>
                        </div>
                        <ion-button
                            color="medium"
                            fill="outline"
                            v-if="chat?.status === 'streaming' || chat?.status === 'submitted'"
                            type="button"
                            @click="chat?.stop()"
                        >
                            {{ t('chat.stop') }}
                        </ion-button>
                        <ion-button color="primary" fill="solid" v-else type="button" class="px-5" :disabled="sending" @click="handleSubmit()">
                            {{ t('chat.send') }}
                        </ion-button>
                    </div>
                </div>
            </div>
        </ion-content>

        <!-- 附件选择弹层：可选最近上传的附件，也可直接拍照/选文件上传 -->
        <ion-modal :is-open="attachPickerOpen" @did-dismiss="attachPickerOpen = false">
            <ion-header class="ion-no-border">
                <ion-toolbar>
                    <ion-title class="text-sm font-black">{{ t('chat.attach') }}</ion-title>
                    <ion-buttons slot="end">
                        <ion-button color="medium" fill="clear" type="button" class="px-2" :aria-label="t('common.close')" @click="attachPickerOpen = false">
                            ✕
                        </ion-button>
                    </ion-buttons>
                </ion-toolbar>
            </ion-header>
            <ion-content class="ion-padding">
                <div class="flex gap-2">
                    <ion-button
                        color="medium"
                        fill="outline"
                        v-if="nativeShell"
                        type="button"
                        class="flex-1 py-2"
                        :disabled="attachUploading"
                        @click="attachFromDevice('photo')"
                    >
                        📷 {{ t('attachments.takePhoto') }}
                    </ion-button>
                    <ion-button color="medium" fill="outline" type="button" class="flex-1 py-2" :disabled="attachUploading" @click="attachFromDevice('file')">
                        {{ attachUploading ? t('attachments.uploading') : t('chat.uploadAndAttach') }}
                    </ion-button>
                </div>

                <div v-if="attachLoading" class="mt-3 space-y-2">
                    <div v-for="i in 3" :key="i" class="app-bg-surface-3 h-12 animate-pulse rounded-md" />
                </div>
                <div v-else-if="attachOptions.length" class="mt-3 space-y-2">
                    <button
                        v-for="item in attachOptions"
                        :key="item.id"
                        type="button"
                        class="app-border-line app-bg-surface flex w-full items-center gap-3 rounded-2xl border p-2.5 text-left shadow-sm"
                        @click="pickAttachment(item)"
                    >
                        <span class="app-bg-surface-3 flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg">
                            <!-- 缩略图走媒体白名单：列表里的相对地址在原生壳解析到 capacitor://localhost 必裂图，守卫返回空串时回退占位图标 -->
                            <img
                                v-if="item.isImage && renderableMediaUrl(item.url)"
                                :src="renderableMediaUrl(item.url)"
                                :alt="item.filename"
                                class="h-full w-full object-cover"
                            />
                            <span v-else class="text-sm">📄</span>
                        </span>
                        <span class="min-w-0 flex-1">
                            <span class="block truncate text-xs font-bold">{{ item.filename }}</span>
                            <span class="app-text-faint text-xxs">{{ formatBytes(item.size) }}</span>
                        </span>
                        <ion-badge color="success" v-if="pendingAttachments.some((a) => a.id === item.id)" class="text-xxs shrink-0">✓</ion-badge>
                    </button>
                </div>
                <p v-else class="app-text-faint mt-6 text-center text-xs">{{ t('attachments.empty') }}</p>
            </ion-content>
        </ion-modal>

        <!-- 附件图片预览：交给 ion-modal 统一处理 Esc / 遮罩关闭、焦点圈闭与滚动锁 -->
        <ion-modal :is-open="!!previewImage" class="preview-modal" @did-dismiss="previewImage = ''">
            <ion-content :scroll-y="false" class="preview-modal-content">
                <div class="relative flex h-full w-full items-center justify-center p-4" @click="previewImage = ''">
                    <button
                        type="button"
                        class="app-bg-surface-3 app-text-strong absolute top-4 right-4 z-10 flex h-11 w-11 items-center justify-center rounded-full text-lg"
                        :aria-label="t('common.close')"
                        @click.stop="previewImage = ''"
                    >
                        ✕
                    </button>
                    <img :src="previewImage" :alt="t('attachments.preview')" class="max-h-full max-w-full rounded-xl object-contain" @click.stop />
                </div>
            </ion-content>
        </ion-modal>

        <!-- 会话切换弹层 -->
        <ion-modal :is-open="convModalOpen" @did-dismiss="convModalOpen = false">
            <ion-header class="ion-no-border">
                <ion-toolbar>
                    <ion-title class="text-sm font-black">{{ t('nav.conversations') }}</ion-title>
                    <ion-buttons slot="end">
                        <ion-button color="medium" fill="clear" type="button" :aria-label="t('common.close')" @click="convModalOpen = false">✕</ion-button>
                    </ion-buttons>
                </ion-toolbar>
            </ion-header>
            <ion-content class="ion-padding">
                <ion-button color="primary" fill="solid" class="mb-3" @click="resetToDraft()">＋ {{ t('chat.newChat') }}</ion-button>
                <ul class="space-y-2">
                    <li
                        v-for="c in conversations"
                        :key="c.id"
                        class="app-border-line app-bg-surface flex items-center justify-between rounded-2xl border p-3 shadow-sm"
                    >
                        <button type="button" class="min-w-0 flex-1 text-left" @click="switchConversation(c)">
                            <p class="truncate text-xs font-semibold">{{ c.title }}</p>
                            <p class="app-text-faint text-xxs mt-0.5">{{ formatDate(c.updatedAt) }}</p>
                        </button>
                        <button
                            type="button"
                            class="app-text-faint ml-2 p-1"
                            :aria-label="t('chat.renameConversation')"
                            :title="t('chat.renameConversation')"
                            @click="renameConv(c, $event)"
                        >
                            ✏️
                        </button>
                        <button type="button" class="app-text-faint ml-1 p-1" :aria-label="t('common.delete')" @click="deleteConv(c.id, $event)">🗑</button>
                    </li>
                    <li v-if="!conversations.length" class="app-text-faint py-8 text-center text-xs">{{ t('chat.noMessages') }}</li>
                </ul>
            </ion-content>
        </ion-modal>

        <!-- 智能体切换弹层 -->
        <ion-modal :is-open="agentModalOpen" @did-dismiss="agentModalOpen = false">
            <ion-header class="ion-no-border">
                <ion-toolbar>
                    <ion-title class="text-sm font-black">{{ t('chat.selectAgent') }}</ion-title>
                    <ion-buttons slot="end">
                        <ion-button color="medium" fill="clear" type="button" :aria-label="t('common.close')" @click="agentModalOpen = false">✕</ion-button>
                    </ion-buttons>
                </ion-toolbar>
                <ion-toolbar class="px-2">
                    <ion-searchbar
                        v-model="agentSearch"
                        :placeholder="t('chat.searchAgent')"
                        :aria-label="t('chat.searchAgent')"
                        :debounce="150"
                        class="p-0 text-xs"
                    />
                </ion-toolbar>
            </ion-header>
            <ion-content class="ion-padding">
                <div v-if="agentsLoading" class="space-y-2">
                    <div v-for="i in 4" :key="i" class="app-bg-surface-3 h-14 animate-pulse rounded-xl" />
                </div>
                <div
                    v-else-if="agentsError"
                    class="app-bg-danger-soft app-border-danger-soft app-text-danger flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
                >
                    <span>{{ agentsError }}</span>
                    <ion-button color="primary" fill="clear" type="button" class="text-xxs shrink-0 px-3 py-1" @click="loadAgentOptions">{{
                        t('common.retry')
                    }}</ion-button>
                </div>
                <div v-else-if="filteredAgents.length" class="space-y-2">
                    <button
                        v-for="item in filteredAgents"
                        :key="item.id"
                        type="button"
                        class="app-border-line flex w-full items-center gap-3 rounded-2xl border p-3 text-left shadow-sm transition-colors"
                        :class="item.id === agentId ? 'app-bg-brand-soft app-border-brand-soft app-text-brand-text' : 'app-bg-surface app-active-bg-surface-3'"
                        @click="selectAgent(item.id)"
                    >
                        <span class="app-bg-surface-3 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-lg">
                            {{ item.emoji || item.avatar || '🤖' }}
                        </span>
                        <span class="min-w-0 flex-1">
                            <span class="block truncate text-xs font-bold">{{ item.name }}</span>
                            <span class="app-text-faint text-xxs mt-0.5 block truncate">{{ item.description || t('common.none') }}</span>
                        </span>
                        <span v-if="item.id === agentId" class="text-xs">✓</span>
                    </button>
                </div>
                <p v-else class="app-text-faint py-8 text-center text-xs">{{ t('agents.noAgents') }}</p>
            </ion-content>
        </ion-modal>
    </PageShell>
</template>
