import { useChat } from '@ai-sdk/vue';
import {
    buildChatSendInput,
    extractApiError,
    extractToolNames,
    formatDateTime,
    isQuotaError,
    parseChatSegments,
    toExportMessageParts,
    type AgentDetail,
    type AttachmentRecord,
    type ChatFilePart,
    type ChatFileSegment,
    type ChatMessage,
    type ChatSendInput,
    type ConversationSummary,
} from '@commons/contract';
import { formatConversationMarkdown } from '@commons/markdown-export';
import { DefaultChatTransport, type UIMessage } from 'ai/ui';
import { computed, effectScope, onUnmounted, ref, shallowRef, watch, type Ref } from 'vue';
import { api, apiUrl, getToken } from '../api/auth';

/**
 * Mobile 端 AI SDK useChat 响应式包装。
 *
 * `__convId` 与 Web 端同语义：标记实例归属的会话 id，供 handleSubmit 的发送前归属比对。
 */
export type OwnedChatState = {
    readonly __convId: string | null;
    readonly messages: ReadonlyArray<UIMessage>;
    readonly status: 'ready' | 'submitted' | 'streaming' | 'error';
    readonly error: Error | undefined;
    stop: () => void;
    reload: () => Promise<void>;
    send: (content: ChatSendInput) => Promise<void>;
    dispose: () => void;
};

export interface UseMobileChatOptions {
    agentId: Ref<string>;
    t: (key: string, params?: Record<string, unknown>) => string;
    locale: Ref<string>;
    confirmDialog: (message: string) => Promise<boolean>;
    promptDialog: (title: string, defaultValue?: string, placeholder?: string) => Promise<string | null>;
    toast: (message: string) => void;
    onAfterSend?: () => void;
    onCloseHistoryModal?: () => void;
}

export function attachmentIdOf(url: string): string | null {
    return /^\/api\/attachments\/([^/]+)\/raw$/.exec(url)?.[1] ?? null;
}

/** 释放旧实例：先停流再销毁作用域，避免旧流继续消费 */
function disposeChat(instance: OwnedChatState | null) {
    if (!instance) return;
    try {
        instance.stop();
    } catch {
        // 已结束
    }
    instance.dispose();
}

/**
 * 把待发送附件解析成 AI SDK 媒体 file parts（与 Web 端 resolveChatParts 同语义）。
 * 优先走服务端 chat-parts（私有桶回稳定站内路径、公开桶回公共地址）；
 * 接口异常或空返回时回退站内 /raw 路径——虽不如服务端权威，但不会写入会过期的签名地址。
 */
async function resolveChatParts(items: AttachmentRecord[]): Promise<ChatFilePart[]> {
    if (!items.length) return [];
    try {
        const res = await api<{ parts: ChatFilePart[] }>('/api/attachments/chat-parts', {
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
            type: 'file' as const,
            url: `/api/attachments/${encodeURIComponent(item.id)}/raw`,
            mediaType,
            filename: item.filename,
            metadata: { filename: item.filename, attachmentId: item.id },
        };
    });
}

export function useMobileChat(options: UseMobileChatOptions) {
    const { agentId, t, locale, confirmDialog, promptDialog, toast, onAfterSend, onCloseHistoryModal } = options;

    const agentInfo = ref<AgentDetail | null>(null);
    const chat = shallowRef<OwnedChatState | null>(null);
    const input = ref('');
    const conversationId = ref<string | null>(null);
    const conversations = ref<ConversationSummary[]>([]);
    const pendingAttachments = ref<AttachmentRecord[]>([]);
    const sending = ref(false);
    const loadError = ref('');

    /**
     * 组件卸载标记：onUnmounted 之后仍在途的异步续体发现已卸载就直接返回，
     * 不再写状态或继续发送。chatToken 只覆盖「会话被换掉」，覆盖不了卸载。
     */
    let unmounted = false;

    /**
     * 快速切换会话时的过期响应护栏：迟到的响应不得覆盖用户当前选中的会话。
     * onUnmounted 同样会递增它，让所有以它为准的续体在卸载后一并失效。
     */
    let chatToken = 0;

    /**
     * 私有桶历史消息里存的是站内相对地址 `/api/attachments/{id}/raw`，原生壳两处都不成立：
     * 相对路径会解析到 capacitor://localhost，而 `<img>`/`<a>` 也带不上 Bearer。
     * 这里按附件 id 换取服务端预签名地址；换不到就退回绝对化的站内地址（浏览器带 cookie 仍可读）。
     */
    const mediaUrls = ref(new Map<string, string>());
    const mediaPending = new Set<string>();
    const failedMedia = ref(new Set<string>());

    async function resolveMedia(id: string) {
        if (mediaUrls.value.has(id) || mediaPending.has(id)) return;
        mediaPending.add(id);
        try {
            const res = await api<{ url?: string }>(`/api/attachments/${encodeURIComponent(id)}/url`);
            if (res.url && !unmounted) mediaUrls.value.set(id, res.url);
        } catch {
            // 换不到预签名地址时维持站内路径，不额外打扰用户
        } finally {
            mediaPending.delete(id);
        }
    }

    function mediaUrl(seg: ChatFileSegment): string {
        const id = seg.attachmentId ?? attachmentIdOf(seg.url);
        const presigned = id ? mediaUrls.value.get(id) : undefined;
        if (presigned) return presigned;
        // 兜底只放行附件 raw 地址：避免模型/历史可控的 URL 让原生壳带凭证访问任意同源路径
        return attachmentIdOf(seg.url) ? apiUrl(seg.url) : '';
    }

    function mediaKey(seg: ChatFileSegment): string {
        return seg.attachmentId ?? attachmentIdOf(seg.url) ?? seg.url;
    }

    function isMediaFailed(seg: ChatFileSegment): boolean {
        return failedMedia.value.has(mediaKey(seg));
    }

    function markMediaFailed(seg: ChatFileSegment): void {
        failedMedia.value.add(mediaKey(seg));
        // 预签名地址会过期：换掉缓存，下次进入会话（负缓存已清空）时重新换取
        const id = seg.attachmentId ?? attachmentIdOf(seg.url);
        if (id) mediaUrls.value.delete(id);
    }

    const segments = computed(() =>
        chat.value
            ? chat.value.messages.map((m: UIMessage) => ({
                  m,
                  segs: parseChatSegments(m.parts, { attachedFileLabel: t('chat.attachedFile') }),
                  tools: extractToolNames(m.parts),
                  isUser: m.role === 'user',
              }))
            : [],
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

    function buildChat(convId: string | null, history: UIMessage[] = []): OwnedChatState {
        // 草稿 / 新会话 / 历史会话都经这里换 Chat 实例：换会话就清掉媒体负缓存，重新给图片一次加载机会
        failedMedia.value = new Set();
        const transport = new DefaultChatTransport<UIMessage>({
            api: apiUrl('/api/chat'),
            credentials: 'include',
            headers: (): Record<string, string> => {
                const token = getToken();
                return token ? { Authorization: `Bearer ${token}` } : {};
            },
            prepareSendMessagesRequest: ({ messages }) => {
                const lastUser = [...messages].reverse().find((message) => message.role === 'user');
                return {
                    body: {
                        agentId: agentId.value,
                        conversationId: convId ?? undefined,
                        messages: lastUser ? [lastUser] : [],
                    },
                };
            },
        });
        const scope = effectScope();
        const chatApi = scope.run(() =>
            useChat<UIMessage>(() => ({
                id: convId ?? `draft-${crypto.randomUUID()}`,
                messages: history,
                transport,
            })),
        );
        if (!chatApi) throw new Error('Failed to initialize chat instance');
        const state: OwnedChatState = {
            __convId: convId,
            get messages() {
                return chatApi.messages.value;
            },
            get status() {
                return chatApi.status.value;
            },
            get error() {
                return chatApi.error.value;
            },
            stop: () => {
                void chatApi.stop();
            },
            reload: () => chatApi.regenerate(),
            send: (content) => chatApi.sendMessage({ parts: content.parts as UIMessage['parts'] }),
            dispose: () => {
                void chatApi.stop();
                scope.stop();
            },
        };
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

    /** 加载会话列表；失败保留已加载的列表，避免头部计数与弹层瞬间清空 */
    async function loadConversations(): Promise<boolean> {
        if (unmounted) return false;
        const token = chatToken;
        try {
            const list = await api<ConversationSummary[]>(`/api/conversations?agentId=${encodeURIComponent(agentId.value)}`);
            if (token === chatToken) conversations.value = list;
            return true;
        } catch {
            return false;
        }
    }

    async function switchConversation(conv: ConversationSummary) {
        if (unmounted) return;
        const token = ++chatToken;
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
            loadError.value = '';
        } catch (e) {
            if (token !== chatToken) return;
            chat.value = buildChat(conv.id);
            loadError.value = extractApiError(e, t('chat.historyLoadFailed'));
        }
        onCloseHistoryModal?.();
    }

    /** 复位成纯本地新会话（不预建空会话，首次发送才 POST 建会话） */
    function resetToDraft() {
        ++chatToken;
        disposeChat(chat.value);
        conversationId.value = null;
        chat.value = buildChat(null);
        loadError.value = '';
        onCloseHistoryModal?.();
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
        onCloseHistoryModal?.();
    }

    async function deleteConv(id: string, event: Event) {
        event.stopPropagation();
        if (!(await confirmDialog(t('chat.deleteConfirm')))) return;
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

    /** 首载与切智能体共用：复位到草稿态 → 拉新智能体的详情与会话列表 → 进入最新会话或保持草稿 */
    async function initForAgent() {
        resetToDraft();
        const token = chatToken;
        pendingAttachments.value = [];
        agentInfo.value = null;
        conversations.value = [];
        const [convOk] = await Promise.all([loadConversations(), loadAgentInfo()]);
        if (token !== chatToken) return;
        if (conversations.value.length > 0) {
            await switchConversation(conversations.value[0]!);
        } else {
            resetToDraft();
            if (!convOk && !loadError.value) loadError.value = t('common.loadFailed');
        }
    }

    function handleRegenerate() {
        const current = chat.value;
        if (sending.value || !current || current.status === 'streaming' || current.status === 'submitted') return;
        void current.reload();
    }

    async function handleSubmit(overrideText?: string) {
        const text = (overrideText ?? input.value).trim();
        if (!text && !pendingAttachments.value.length) return;
        if (sending.value) return;
        sending.value = true;
        loadError.value = '';
        try {
            if (!conversationId.value || !chat.value) {
                await startNewConversation();
                if (unmounted) return;
                if (!conversationId.value || !chat.value) return;
            }

            const target = chat.value;
            const targetConversationId = conversationId.value;
            const files = await resolveChatParts(pendingAttachments.value);
            if (unmounted) return;
            if (chat.value !== target || conversationId.value !== targetConversationId || target.__convId !== targetConversationId) return;

            input.value = '';
            pendingAttachments.value = [];
            const content = buildChatSendInput(text, files);
            try {
                await target.send(content);
            } catch (e) {
                if (chat.value === target) loadError.value = extractApiError(e, t('common.error'));
            }
            await loadConversations();
            if (!unmounted) onAfterSend?.();
        } catch (e) {
            if (!unmounted) loadError.value = extractApiError(e, t('common.error'));
        } finally {
            sending.value = false;
        }
    }

    /** 复制当前会话为 Markdown 文本：与 web 端共用 commons 序列化器 */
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
                parts: toExportMessageParts(message.parts),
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

    onUnmounted(() => {
        unmounted = true;
        chatToken += 1;
        disposeChat(chat.value);
        chat.value = null;
    });

    return {
        agentInfo,
        chat,
        input,
        conversationId,
        conversations,
        pendingAttachments,
        sending,
        loadError,
        segments,
        isQuotaExceeded,
        errorText,
        mediaUrl,
        isMediaFailed,
        markMediaFailed,
        initForAgent,
        switchConversation,
        resetToDraft,
        deleteConv,
        renameConv,
        handleSubmit,
        handleRegenerate,
        copyConversationMarkdown,
        isUnmounted: () => unmounted,
        currentToken: () => chatToken,
    };
}
