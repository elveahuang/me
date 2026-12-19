import { createRouter, createWebHistory } from '@ionic/vue-router';
import type { RouteRecordRaw } from 'vue-router';
import { checkSessionDecision } from '../api/auth';
import { resolveMobileRedirectPath } from '../utils/nav-link';
import HomeView from '../views/HomeView.vue';
import LoginView from '../views/LoginView.vue';
import MeView from '../views/MeView.vue';
import RegisterView from '../views/RegisterView.vue';
import TabsView from '../views/TabsView.vue';

const routes: RouteRecordRaw[] = [
    { path: '/', redirect: '/home' },
    { path: '/login', name: 'Login', component: LoginView },
    { path: '/register', name: 'Register', component: RegisterView },
    {
        path: '/tabs',
        component: TabsView,
        children: [
            { path: '', redirect: '/tabs/home' },
            { path: 'home', name: 'Home', component: HomeView },
            { path: 'membership', name: 'MembershipTab', component: () => import('../views/MembershipView.vue') },
            { path: 'me', name: 'Me', component: MeView },
        ],
    },
    { path: '/home', redirect: '/tabs/home' },
    { path: '/membership', redirect: '/tabs/membership' },
    { path: '/me', redirect: '/tabs/me' },
    // 对话页体积最大（Markdown / TanStack AI）且不在首屏路径上，按需加载；
    // Home / Me / Login / Register / Tabs 是首屏与登录页，保持静态 import
    { path: '/chat/:agentId', name: 'Chat', component: () => import('../views/ChatView.vue') },
    { path: '/news', name: 'News', component: () => import('../views/NewsView.vue') },
    { path: '/news/:id', name: 'NewsDetail', component: () => import('../views/NewsDetailView.vue') },
    { path: '/notifications', name: 'Notifications', component: () => import('../views/NotificationsView.vue') },
    { path: '/attachments', name: 'Attachments', component: () => import('../views/AttachmentsView.vue') },
    { path: '/orders', name: 'Orders', component: () => import('../views/OrdersView.vue') },
    { path: '/wechat-callback', name: 'WechatCallback', component: () => import('../views/WechatCallbackView.vue') },
];

const router = createRouter({
    history: createWebHistory(import.meta.env.BASE_URL),
    routes,
});

router.beforeEach(async (to) => {
    if (to.name === 'Login' || to.name === 'Register' || to.name === 'WechatCallback') {
        if (to.name === 'WechatCallback') return true;
        const { session } = await checkSessionDecision();
        // 已登录却落在认证页（如在登录页刷新）：redirect 有效就原路送回，否则回首页
        if (session) return resolveMobileRedirectPath(to.query.redirect) ?? '/home';
        return true;
    }
    const { session, offline } = await checkSessionDecision();
    if (!session) {
        // offline 表示探针失败而非确定未登录：带上标记让登录页提示网络问题，
        // 否则弱网冷启动的用户会被静默带到登录页，误以为自己被登出
        const query: Record<string, string> = {};
        // 记录被拦截的目标（只认白名单内的站内路径），登录后原路送回
        const redirect = resolveMobileRedirectPath(to.fullPath);
        if (redirect) query.redirect = redirect;
        if (offline) query.network = '1';
        return { path: '/login', query };
    }
    return true;
});

export default router;
