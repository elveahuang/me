import { useNavigate } from '@tanstack/vue-router';
import { useSession, useState } from '~/lib/app-state';

/**
 * 统一登出：清会话 → 复位共享的未读角标 → 跳登录页。
 *
 * 未读角标（`useState('shell-unread')`）是跨组件共享的派生状态，头部铃铛与个人中心的消息分区都读它，
 * 而它不在 `useSession().signOut()` 的职责里——只清会话的话，上一个账号的未读数会一直挂到下一次
 * 60 秒轮询才归零；登录/注册页与外壳共用同一个头部，换账号登录后还会先看到上一个人的角标。
 * 登出入口分散在外壳抽屉、用户菜单、个人中心与管理后台外壳四处，收口在这里避免再漏。
 *
 * 调用方负责自己的本地 UI 状态（关闭抽屉、清提示等）与失败提示：
 * `signOut` 失败时原样抛出，本地会话保持不变、不跳转，避免「退了还在线上」。
 */
export function useLogout() {
    const navigate = useNavigate();
    const { signOut } = useSession();

    async function logout() {
        await signOut();
        // 改的是同一个 ref 的值而不是换一个新 ref：持有旧引用的组件（外壳、消息分区）才会跟着归零
        useState('shell-unread', () => 0).value = 0;
        await navigate({ to: '/login' });
    }

    return { logout };
}
