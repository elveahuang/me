// 本文件由 scripts/generate-api-router.mjs 自动生成，请勿手改。
import type { EventHandler } from 'h3';

import handler37 from './api/admin/agents.get';
import handler38 from './api/admin/agents.post';
import handler8 from './api/admin/agents/[id].delete';
import handler9 from './api/admin/agents/[id].patch';
import handler10 from './api/admin/agents/auto-config.post';
import handler39 from './api/admin/attachments.get';
import handler11 from './api/admin/attachments/[id].delete';
import handler40 from './api/admin/bulletins';
import handler12 from './api/admin/bulletins/[id]';
import handler41 from './api/admin/conversations.get';
import handler13 from './api/admin/conversations/[id]';
import handler42 from './api/admin/knowledge-bases';
import handler14 from './api/admin/knowledge-bases/[kbId]';
import handler1 from './api/admin/knowledge-bases/[kbId]/documents';
import handler0 from './api/admin/knowledge-bases/[kbId]/documents/[documentId].delete';
import handler2 from './api/admin/knowledge-bases/[kbId]/reindex.post';
import handler3 from './api/admin/knowledge-bases/[kbId]/search.get';
import handler43 from './api/admin/mcp-servers';
import handler15 from './api/admin/mcp-servers/[id]';
import handler4 from './api/admin/mcp-servers/[id]/tools.get';
import handler44 from './api/admin/news';
import handler16 from './api/admin/news/[id]';
import handler45 from './api/admin/notifications';
import handler17 from './api/admin/notifications/[id].delete';
import handler46 from './api/admin/orders.get';
import handler18 from './api/admin/orders/clean-stale.post';
import handler47 from './api/admin/plans.get';
import handler48 from './api/admin/plans.post';
import handler19 from './api/admin/plans/[id].delete';
import handler20 from './api/admin/plans/[id].patch';
import handler49 from './api/admin/providers';
import handler21 from './api/admin/providers/[id]';
import handler5 from './api/admin/providers/[id]/test.post';
import handler50 from './api/admin/skills';
import handler22 from './api/admin/skills/[id].delete';
import handler23 from './api/admin/skills/[id].patch';
import handler51 from './api/admin/stats.get';
import handler52 from './api/admin/storage';
import handler24 from './api/admin/storage/[id]';
import handler25 from './api/admin/storage/[id].patch';
import handler6 from './api/admin/storage/[id]/test.post';
import handler53 from './api/admin/system-settings';
import handler54 from './api/admin/target-users.get';
import handler55 from './api/admin/tools';
import handler26 from './api/admin/tools/[id].delete';
import handler27 from './api/admin/tools/[id].patch';
import handler56 from './api/admin/users.get';
import handler28 from './api/admin/users/[id].delete';
import handler29 from './api/admin/users/action/index';
import handler71 from './api/agents.get';
import handler57 from './api/agents/[id].get';
import handler72 from './api/attachments.get';
import handler73 from './api/attachments.post';
import handler58 from './api/attachments/[id].delete';
import handler30 from './api/attachments/[id]/raw.get';
import handler31 from './api/attachments/[id]/url.get';
import handler59 from './api/attachments/chat-parts.post';
import handler60 from './api/attachments/complete.post';
import handler61 from './api/attachments/presign.post';
import handler62 from './api/auth/wechat.get';
import handler32 from './api/auth/wechat/callback.get';
import handler33 from './api/auth/wechat/status.get';
import handler63 from './api/billing/membership.get';
import handler64 from './api/billing/orders.get';
import handler65 from './api/billing/orders.post';
import handler34 from './api/billing/orders/[orderNo].get';
import handler7 from './api/billing/orders/[orderNo]/mock-pay.post';
import handler74 from './api/bulletins.get';
import handler75 from './api/chat.post';
import handler76 from './api/completion';
import handler77 from './api/conversations.get';
import handler78 from './api/conversations.post';
import handler66 from './api/conversations/[id]';
import handler67 from './api/conversations/[id].patch';
import handler35 from './api/conversations/[id]/messages.get';
import handler79 from './api/health.get';
import handler80 from './api/me.get';
import handler81 from './api/news.get';
import handler68 from './api/news/[id].get';
import handler82 from './api/notifications.get';
import handler69 from './api/notifications/read.post';
import handler70 from './api/notifications/unread.get';
import handler36 from './api/pay/notify/wechat.post';
import handler83 from './api/plans.get';
import handler84 from './api/system-settings.get';

export interface ApiRouteEntry {
    method: string;
    path: string;
    handler: EventHandler;
}

export const API_ROUTES: ApiRouteEntry[] = [
    { method: 'DELETE', path: '/api/admin/knowledge-bases/:kbId/documents/:documentId', handler: handler0 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/knowledge-bases/:kbId/documents', handler: handler1 as unknown as EventHandler },
    { method: 'POST', path: '/api/admin/knowledge-bases/:kbId/reindex', handler: handler2 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/knowledge-bases/:kbId/search', handler: handler3 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/mcp-servers/:id/tools', handler: handler4 as unknown as EventHandler },
    { method: 'POST', path: '/api/admin/providers/:id/test', handler: handler5 as unknown as EventHandler },
    { method: 'POST', path: '/api/admin/storage/:id/test', handler: handler6 as unknown as EventHandler },
    { method: 'POST', path: '/api/billing/orders/:orderNo/mock-pay', handler: handler7 as unknown as EventHandler },
    { method: 'DELETE', path: '/api/admin/agents/:id', handler: handler8 as unknown as EventHandler },
    { method: 'PATCH', path: '/api/admin/agents/:id', handler: handler9 as unknown as EventHandler },
    { method: 'POST', path: '/api/admin/agents/auto-config', handler: handler10 as unknown as EventHandler },
    { method: 'DELETE', path: '/api/admin/attachments/:id', handler: handler11 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/bulletins/:id', handler: handler12 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/conversations/:id', handler: handler13 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/knowledge-bases/:kbId', handler: handler14 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/mcp-servers/:id', handler: handler15 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/news/:id', handler: handler16 as unknown as EventHandler },
    { method: 'DELETE', path: '/api/admin/notifications/:id', handler: handler17 as unknown as EventHandler },
    { method: 'POST', path: '/api/admin/orders/clean-stale', handler: handler18 as unknown as EventHandler },
    { method: 'DELETE', path: '/api/admin/plans/:id', handler: handler19 as unknown as EventHandler },
    { method: 'PATCH', path: '/api/admin/plans/:id', handler: handler20 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/providers/:id', handler: handler21 as unknown as EventHandler },
    { method: 'DELETE', path: '/api/admin/skills/:id', handler: handler22 as unknown as EventHandler },
    { method: 'PATCH', path: '/api/admin/skills/:id', handler: handler23 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/storage/:id', handler: handler24 as unknown as EventHandler },
    { method: 'PATCH', path: '/api/admin/storage/:id', handler: handler25 as unknown as EventHandler },
    { method: 'DELETE', path: '/api/admin/tools/:id', handler: handler26 as unknown as EventHandler },
    { method: 'PATCH', path: '/api/admin/tools/:id', handler: handler27 as unknown as EventHandler },
    { method: 'DELETE', path: '/api/admin/users/:id', handler: handler28 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/users/action', handler: handler29 as unknown as EventHandler },
    { method: 'GET', path: '/api/attachments/:id/raw', handler: handler30 as unknown as EventHandler },
    { method: 'GET', path: '/api/attachments/:id/url', handler: handler31 as unknown as EventHandler },
    { method: 'GET', path: '/api/auth/wechat/callback', handler: handler32 as unknown as EventHandler },
    { method: 'GET', path: '/api/auth/wechat/status', handler: handler33 as unknown as EventHandler },
    { method: 'GET', path: '/api/billing/orders/:orderNo', handler: handler34 as unknown as EventHandler },
    { method: 'GET', path: '/api/conversations/:id/messages', handler: handler35 as unknown as EventHandler },
    { method: 'POST', path: '/api/pay/notify/wechat', handler: handler36 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/agents', handler: handler37 as unknown as EventHandler },
    { method: 'POST', path: '/api/admin/agents', handler: handler38 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/attachments', handler: handler39 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/bulletins', handler: handler40 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/conversations', handler: handler41 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/knowledge-bases', handler: handler42 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/mcp-servers', handler: handler43 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/news', handler: handler44 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/notifications', handler: handler45 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/orders', handler: handler46 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/plans', handler: handler47 as unknown as EventHandler },
    { method: 'POST', path: '/api/admin/plans', handler: handler48 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/providers', handler: handler49 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/skills', handler: handler50 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/stats', handler: handler51 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/storage', handler: handler52 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/system-settings', handler: handler53 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/target-users', handler: handler54 as unknown as EventHandler },
    { method: 'ALL', path: '/api/admin/tools', handler: handler55 as unknown as EventHandler },
    { method: 'GET', path: '/api/admin/users', handler: handler56 as unknown as EventHandler },
    { method: 'GET', path: '/api/agents/:id', handler: handler57 as unknown as EventHandler },
    { method: 'DELETE', path: '/api/attachments/:id', handler: handler58 as unknown as EventHandler },
    { method: 'POST', path: '/api/attachments/chat-parts', handler: handler59 as unknown as EventHandler },
    { method: 'POST', path: '/api/attachments/complete', handler: handler60 as unknown as EventHandler },
    { method: 'POST', path: '/api/attachments/presign', handler: handler61 as unknown as EventHandler },
    { method: 'GET', path: '/api/auth/wechat', handler: handler62 as unknown as EventHandler },
    { method: 'GET', path: '/api/billing/membership', handler: handler63 as unknown as EventHandler },
    { method: 'GET', path: '/api/billing/orders', handler: handler64 as unknown as EventHandler },
    { method: 'POST', path: '/api/billing/orders', handler: handler65 as unknown as EventHandler },
    { method: 'ALL', path: '/api/conversations/:id', handler: handler66 as unknown as EventHandler },
    { method: 'PATCH', path: '/api/conversations/:id', handler: handler67 as unknown as EventHandler },
    { method: 'GET', path: '/api/news/:id', handler: handler68 as unknown as EventHandler },
    { method: 'POST', path: '/api/notifications/read', handler: handler69 as unknown as EventHandler },
    { method: 'GET', path: '/api/notifications/unread', handler: handler70 as unknown as EventHandler },
    { method: 'GET', path: '/api/agents', handler: handler71 as unknown as EventHandler },
    { method: 'GET', path: '/api/attachments', handler: handler72 as unknown as EventHandler },
    { method: 'POST', path: '/api/attachments', handler: handler73 as unknown as EventHandler },
    { method: 'GET', path: '/api/bulletins', handler: handler74 as unknown as EventHandler },
    { method: 'POST', path: '/api/chat', handler: handler75 as unknown as EventHandler },
    { method: 'ALL', path: '/api/completion', handler: handler76 as unknown as EventHandler },
    { method: 'GET', path: '/api/conversations', handler: handler77 as unknown as EventHandler },
    { method: 'POST', path: '/api/conversations', handler: handler78 as unknown as EventHandler },
    { method: 'GET', path: '/api/health', handler: handler79 as unknown as EventHandler },
    { method: 'GET', path: '/api/me', handler: handler80 as unknown as EventHandler },
    { method: 'GET', path: '/api/news', handler: handler81 as unknown as EventHandler },
    { method: 'GET', path: '/api/notifications', handler: handler82 as unknown as EventHandler },
    { method: 'GET', path: '/api/plans', handler: handler83 as unknown as EventHandler },
    { method: 'GET', path: '/api/system-settings', handler: handler84 as unknown as EventHandler },
];
