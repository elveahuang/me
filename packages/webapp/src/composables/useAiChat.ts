import { useChat } from '@ai-sdk/vue';
import { buildChatSendInput, toExportMessageParts, type ChatMessage, type ChatSendInput } from '@commons/contract';
import type { ExportMessage } from '@commons/markdown-export';
import { DefaultChatTransport, type UIMessage } from 'ai/ui';
import { effectScope } from 'vue';

export type ChatConnectionInput = {
    url: string;
    agentId: string;
    conversationId: string | null;
    headers?: (() => Record<string, string>) | Record<string, string>;
    initialMessages?: UIMessage[];
};

/** 把服务端历史 ChatMessage（AI SDK UIMessage 形态）转成客户端初始化消息 */
export function toClientMessages(messages: ChatMessage[]): UIMessage[] {
    return messages.map((message) => ({
        id: message.id,
        role: message.role,
        parts: (Array.isArray(message.parts) ? message.parts : []) as UIMessage['parts'],
    }));
}

/** 把客户端消息映射成 commons 导出契约（保留 AI SDK parts 结构） */
export function toExportMessages(messages: ReadonlyArray<{ id: string; role: string; parts?: ReadonlyArray<unknown> }>): ExportMessage[] {
    return messages.map((message) => ({
        id: message.id,
        role: message.role,
        parts: toExportMessageParts(message.parts),
    }));
}

export interface ChatState {
    readonly messages: ReadonlyArray<UIMessage>;
    readonly status: 'ready' | 'submitted' | 'streaming' | 'error';
    readonly error: Error | undefined;
    stop: () => void;
    reload: () => Promise<void>;
    send: (content: ChatSendInput) => Promise<void>;
    dispose: () => void;
}

/**
 * 创建并包装 AI SDK Vue `useChat` 实例（UI Message Stream 协议）。
 *
 * - 每个会话一个独立 `effectScope`：切换会话/新建对话/卸载时 `dispose()` 会中止在途流并停掉作用域；
 * - 传输层只发送最后一条用户消息（服务端始终以库内历史为准，客户端只在当前会话回放生成新回复）；
 * - 服务端业务错误（限流/配额/权限/密钥缺失）走普通 JSON，`DefaultChatTransport` 会抛出带
 *   `statusCode` 与响应体的 `APICallError`，由契约层 `extractApiError` 统一归一化展示；
 * - `credentials: 'include'` 兼容 Web 同源 cookie；mobile 原生壳用 Bearer header。
 */
export function createChatState(input: ChatConnectionInput): ChatState {
    const headersOption = input.headers;
    const getHeaders = (): Record<string, string> =>
        typeof headersOption === 'function' ? headersOption() : ((headersOption as Record<string, string> | undefined) ?? {});
    const conversationId = input.conversationId ?? null;
    const transport = new DefaultChatTransport<UIMessage>({
        api: input.url,
        credentials: 'include',
        headers: getHeaders,
        prepareSendMessagesRequest: ({ messages }) => {
            const lastUser = [...messages].reverse().find((message) => message.role === 'user');
            return {
                body: {
                    agentId: input.agentId,
                    conversationId: conversationId ?? undefined,
                    messages: lastUser ? [lastUser] : [],
                },
            };
        },
    });
    const scope = effectScope();
    const chat = scope.run(() =>
        useChat<UIMessage>(() => ({
            id: conversationId ?? `draft-${crypto.randomUUID()}`,
            messages: input.initialMessages ?? [],
            transport,
        })),
    );
    if (!chat) throw new Error('Failed to initialize chat instance');

    const state: ChatState = {
        get messages() {
            return chat.messages.value;
        },
        get status() {
            return chat.status.value;
        },
        get error() {
            return chat.error.value;
        },
        stop: () => {
            void chat.stop();
        },
        reload: () => chat.regenerate(),
        send: (content) => chat.sendMessage({ parts: content.parts as UIMessage['parts'] }),
        dispose: () => {
            void chat.stop();
            scope.stop();
        },
    };
    return state;
}

export { buildChatSendInput as buildSendContent };
