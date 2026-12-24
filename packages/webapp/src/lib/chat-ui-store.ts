import { createStore, useSelector } from '@tanstack/vue-store';
import { inject, provide, type InjectionKey, type Ref } from 'vue';

/**
 * 对话界面的跨组件 UI 事件状态（TanStack Store）。
 * 当前只有「侧栏改名后同步 ChatPane 标题」：
 * ChatPane 的标题是自身载入历史时取一次的本地值，ConversationList 的 PATCH 不会回灌，
 * 于是改名后导出 Markdown 仍用旧标题。两者是兄弟组件，走共享 store 而非 props。
 */
export interface ChatUiState {
    renamedConversation: { id: string; title: string } | null;
}

export type ChatUiStore = ReturnType<typeof createChatUiStore>;

const CHAT_UI_STORE_KEY: InjectionKey<ChatUiStore> = Symbol('me.chat-ui-store');

export function createChatUiStore() {
    const store = createStore<ChatUiState>({ renamedConversation: null });

    function setRenamedConversation(payload: { id: string; title: string } | null) {
        store.setState((prev) => ({ ...prev, renamedConversation: payload }));
    }

    return { store, setRenamedConversation };
}

export function provideChatUiStore(): ChatUiStore {
    const chatUi = createChatUiStore();
    provide(CHAT_UI_STORE_KEY, chatUi);
    return chatUi;
}

export function useChatUiStore(): ChatUiStore {
    const injected = inject(CHAT_UI_STORE_KEY, null);
    if (injected) return injected;
    // SSR 请求树外或独立使用时的兜底：每调用方一个实例（服务端不共享）
    return createChatUiStore();
}

export function useRenamedConversation(): Ref<ChatUiState['renamedConversation']> {
    const { store } = useChatUiStore();
    return useSelector(store, (state) => state.renamedConversation);
}
