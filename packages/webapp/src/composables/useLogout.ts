import { useQueryClient } from '@tanstack/vue-query';
import { useNavigate } from '@tanstack/vue-router';
import { useSession } from '~/lib/app-state';

/**
 * 统一登出：清会话 → 清空 Query 缓存 → 跳登录页。
 *
 * Query 缓存里存着上一个账号的未读、通知、附件、订单等数据；
 * 登出时不清空，换账号登录后 30 秒 staleTime 内会直接命中旧数据。
 * 登出入口分散在外壳抽屉、用户菜单、个人中心与管理后台外壳四处，收口在这里避免再漏。
 *
 * 调用方负责自己的本地 UI 状态（关闭抽屉、清提示等）与失败提示：
 * `signOut` 失败时原样抛出，本地会话保持不变、不跳转，避免「退了还在线上」。
 */
export function useLogout() {
    const navigate = useNavigate();
    const queryClient = useQueryClient();
    const { signOut } = useSession();

    async function logout() {
        await signOut();
        queryClient.clear();
        await navigate({ to: '/login' });
    }

    return { logout };
}
