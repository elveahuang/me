import { DefaultChatTransport, type UIMessage } from 'ai/ui';
import type { ChatMessage } from '../contract';

/**
 * Web / Mobile 共用的 AI SDK 聊天传输层构造。
 *
 * - 只发送最后一条用户消息（服务端始终以库内历史为准）；
 * - credentials: 'include' 兼容 Web 同源 cookie，headers 回调给移动端附加 Bearer；
 * - 业务错误（限流/配额/权限/密钥缺失）走普通 JSON，DefaultChatTransport 会抛 APICallError，
 *   由契约层 extractApiError 统一归一化。
 */
export interface ChatTransportOptions {
    url: string;
    agentId: string;
    conversationId?: string | null;
    headers?: () => Record<string, string>;
}

export function createChatTransport(options: ChatTransportOptions): DefaultChatTransport<UIMessage> {
    return new DefaultChatTransport<UIMessage>({
        api: options.url,
        credentials: 'include',
        headers: options.headers ?? (() => ({})),
        prepareSendMessagesRequest: ({ messages }) => {
            const lastUser = [...messages].reverse().find((message) => message.role === 'user');
            return {
                body: {
                    agentId: options.agentId,
                    conversationId: options.conversationId ?? undefined,
                    messages: lastUser ? [lastUser] : [],
                },
            };
        },
    });
}

/** 把服务端历史 ChatMessage（AI SDK UIMessage 形态）转成客户端初始化消息 */
export function toClientMessages(messages: ChatMessage[]): UIMessage[] {
    return messages.map((message) => ({
        id: message.id,
        role: message.role,
        parts: (Array.isArray(message.parts) ? message.parts : []) as UIMessage['parts'],
    }));
}

/** 草稿会话 id：服务端尚未建会话时用于 useChat 的本地实例标识 */
export function draftConversationId(): string {
    return `draft-${crypto.randomUUID()}`;
}
