import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed } from 'vue';
import { useSession } from '~/lib/app-state';
import { unreadCountQueryOptions } from '~/lib/queries';

/**
 * 共享的未读消息数（服务端数据，缓存与轮询由 TanStack Query 托管）。
 * 角标展示值来自 queryCache；标记已读后通过 setUnread 写回本地权威值并失效通知列表。
 */
export function useUnreadCount() {
    const { session } = useSession();
    const queryClient = useQueryClient();
    const query = useQuery(() => ({ ...unreadCountQueryOptions(Boolean(session.value)) }));
    const unread = computed(() => Number(query.data.value ?? 0));

    async function setUnread(value: number) {
        const next = Math.max(0, Number(value) || 0);
        await queryClient.cancelQueries({ queryKey: queryKeys.notifications.unreadCount() });
        queryClient.setQueryData(queryKeys.notifications.unreadCount(), next);
    }

    function refresh() {
        if (!session.value) return;
        void query.refetch();
    }

    return { query, unread, setUnread, refresh };
}
