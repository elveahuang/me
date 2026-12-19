import { extractApiError, type ChatMessage, type ChatPart } from '@commons/contract';
import type { ExportMessage } from '@commons/markdown-export';
import { ChatClient, fetchServerSentEvents, type UIMessage } from '@tanstack/ai-vue';
import { markRaw, reactive } from 'vue';

export type ChatConnectionInput = {
    url: string;
    agentId: string;
    conversationId: string | null;
    headers?: (() => Record<string, string>) | Record<string, string>;
    initialMessages?: UIMessage[];
};

/**
 * 构造 TanStack AI ChatClient（AG-UI SSE）。
 *
 * - `threadId` 必填：尚未落库的新会话用本地草稿 id（`draft-...`），首次发送前由调用方创建会话并重建 client。
 * - 服务端的业务错误（限流/配额/权限/密钥缺失）走普通 JSON 响应；fetchServerSentEvents 默认只保留通用
 *   HTTP 状态文案，所以这里包一层 fetchClient：非 2xx 时解析 JSON 的 statusMessage，
 *   再合成 RUN_ERROR SSE 交给 ChatClient，让它通过统一的 error 状态与 status 字段展示给用户。
 * - `credentials: 'include'` 兼容 Web 同源 cookie；mobile 原生壳用 Bearer header。
 */
export function createChatClient(input: ChatConnectionInput): ChatClient {
    const headersOption = input.headers;
    const getHeaders = (): Record<string, string> =>
        typeof headersOption === 'function' ? headersOption() : ((headersOption as Record<string, string> | undefined) ?? {});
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

    return new ChatClient({
        threadId: input.conversationId ?? `draft-${crypto.randomUUID()}`,
        ...(input.initialMessages?.length ? { initialMessages: input.initialMessages } : {}),
        connection: fetchServerSentEvents(input.url, () => ({
            headers: getHeaders(),
            body: { agentId: input.agentId, conversationId: input.conversationId ?? undefined },
            fetchClient: wrappedFetch,
            credentials: 'include',
        })),
    });
}

/** 把服务端历史 ChatMessage（TanStack UIMessage 形态）转成 ChatClient 初始化消息 */
export function toClientMessages(messages: ChatMessage[]): UIMessage[] {
    return messages.map((message) => ({
        id: message.id,
        role: message.role,
        parts: (Array.isArray(message.parts) ? message.parts : []) as UIMessage['parts'],
    }));
}

/** 把 ChatClient 消息映射成 commons 导出契约（保留 TanStack parts 结构） */
export function toExportMessages(messages: ReadonlyArray<{ id: string; role: string; parts?: ReadonlyArray<unknown> }>): ExportMessage[] {
    return messages.map((message) => ({
        id: message.id,
        role: message.role,
        parts: (message.parts ?? []).map((part) => {
            const raw = part as unknown as Record<string, unknown>;
            return { ...raw, type: typeof raw.type === 'string' ? raw.type : '' };
        }),
    }));
}

/** 当前用户输入与附件 parts 构造成 ChatClient.sendMessage 参数 */
export function buildSendContent(text: string, files: ChatPart[]): string | { content: ChatPart[] } {
    if (!files.length) return text;
    const parts: ChatPart[] = [];
    if (text) parts.push({ type: 'text', content: text });
    parts.push(...files);
    return { content: parts };
}

export interface ChatState {
    messages: ReadonlyArray<UIMessage>;
    status: 'ready' | 'submitted' | 'streaming' | 'error';
    error: Error | undefined;
    stop: () => void;
    reload: () => Promise<void>;
    send: (content: string | { content: ChatPart[] }) => Promise<void>;
    dispose: () => void;
}

/**
 * 把 ChatClient 包装成 Vue 响应式状态对象。
 * 保留固定对象引用（切换会话时由调用方整体替换 `chat.value`），避免快照更新破坏
 * 提交前捕获实例做归属比对的 `chat.value !== current` 护栏。
 */
export function createChatState(client: ChatClient): ChatState {
    const raw = markRaw(client);
    let unsub: (() => void) | null = null;
    const state = reactive<ChatState>({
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
