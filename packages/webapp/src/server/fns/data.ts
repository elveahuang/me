import type { AgentDetail, AgentSummary, ConversationSummary, MeResponse, NewsDetailResponse, OrdersResponse } from '@commons/contract';
import { createServerFn } from '@tanstack/vue-start';
import { getRequestHeaders } from '@tanstack/vue-start/server';
import { auth } from '../utils/auth';
import { apiFetchServer } from './api';

async function hasSession(): Promise<boolean> {
    try {
        const session = await auth.api.getSession({ headers: getRequestHeaders() });
        return Boolean(session?.user);
    } catch {
        return false;
    }
}

export interface HomeData {
    agents: AgentSummary[];
    conversations: ConversationSummary[];
    agentsFailed: boolean;
    conversationsFailed: boolean;
}

export const getHomeData = createServerFn({ method: 'GET', strict: false }).handler(async (): Promise<HomeData> => {
    if (!(await hasSession())) {
        return { agents: [], conversations: [], agentsFailed: false, conversationsFailed: false };
    }
    const [agentsRes, convRes] = await Promise.allSettled([
        apiFetchServer<AgentSummary[]>('/api/agents'),
        apiFetchServer<ConversationSummary[]>('/api/conversations'),
    ]);
    return {
        agents: agentsRes.status === 'fulfilled' ? (agentsRes.value ?? []) : [],
        conversations: convRes.status === 'fulfilled' ? (convRes.value ?? []) : [],
        agentsFailed: agentsRes.status === 'rejected',
        conversationsFailed: convRes.status === 'rejected',
    };
});

export interface ChatAgentPageData {
    agent: AgentDetail | null;
    agentFailed: boolean;
    conversations: ConversationSummary[];
    conversationsFailed: boolean;
}

export const getChatAgentPageData = createServerFn({ method: 'GET', strict: false })
    .validator((data: { agentId: string }) => data)
    .handler(async ({ data }): Promise<ChatAgentPageData> => {
        if (!(await hasSession())) return { agent: null, agentFailed: true, conversations: [], conversationsFailed: true };
        const agentId = data.agentId;
        const [agentRes, convRes] = await Promise.allSettled([
            apiFetchServer<AgentDetail>(`/api/agents/${encodeURIComponent(agentId)}`),
            apiFetchServer<ConversationSummary[]>(`/api/conversations?agentId=${encodeURIComponent(agentId)}`),
        ]);
        return {
            agent: agentRes.status === 'fulfilled' ? agentRes.value : null,
            agentFailed: agentRes.status === 'rejected',
            conversations: convRes.status === 'fulfilled' ? (convRes.value ?? []) : [],
            conversationsFailed: convRes.status === 'rejected',
        };
    });

export interface ProfilePageData {
    me: MeResponse | null;
    orders: OrdersResponse | null;
    meFailed: boolean;
    ordersFailed: boolean;
}

export const getProfilePageData = createServerFn({ method: 'GET', strict: false }).handler(async (): Promise<ProfilePageData> => {
    if (!(await hasSession())) return { me: null, orders: null, meFailed: true, ordersFailed: true };
    const [meRes, ordersRes] = await Promise.allSettled([apiFetchServer<MeResponse>('/api/me'), apiFetchServer<OrdersResponse>('/api/billing/orders')]);
    return {
        me: meRes.status === 'fulfilled' ? meRes.value : null,
        orders: ordersRes.status === 'fulfilled' ? ordersRes.value : null,
        meFailed: meRes.status === 'rejected',
        ordersFailed: ordersRes.status === 'rejected',
    };
});

export const getNewsArticleData = createServerFn({ method: 'GET', strict: false })
    .validator((data: { id: string }) => data)
    .handler(async ({ data }): Promise<NewsDetailResponse | null> => {
        if (!(await hasSession())) return null;
        try {
            return await apiFetchServer<NewsDetailResponse>(`/api/news/${encodeURIComponent(data.id)}`);
        } catch {
            return null;
        }
    });
