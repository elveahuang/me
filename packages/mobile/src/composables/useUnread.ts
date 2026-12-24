import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { computed } from 'vue';
import { unreadCountQueryOptions } from '../lib/queries';

/** 未读消息数的共享状态（服务端数据，缓存与轮询由 TanStack Query 托管）。 */
export function useUnread() {
    const queryClient = useQueryClient();
    const query = useQuery(() => unreadCountQueryOptions());
    const unread = computed(() => Number(query.data.value ?? 0));

    /** 刷新（下拉刷新/回场）：Query 按 queryKey 合并并发请求并丢弃旧结果 */
    async function refresh(_force = false): Promise<number> {
        const res = await query.refetch();
        return typeof res.data === 'number' ? res.data : unread.value;
    }

    /** 本地更新（如标记已读后由接口返回的权威值） */
    async function setUnread(value: number): Promise<void> {
        const next = Math.max(0, Number(value) || 0);
        await queryClient.cancelQueries({ queryKey: queryKeys.notifications.unreadCount() });
        queryClient.setQueryData(queryKeys.notifications.unreadCount(), next);
    }

    /** 退出登录时清零，避免下一个账号看到上个账号的角标 */
    async function resetUnread(): Promise<void> {
        await queryClient.cancelQueries({ queryKey: queryKeys.notifications.unreadCount() });
        queryClient.setQueryData(queryKeys.notifications.unreadCount(), 0);
    }

    return { unread, refresh, setUnread, resetUnread };
}
