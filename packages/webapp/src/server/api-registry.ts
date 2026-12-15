import type { ApiRouteMap } from './utils/api-context';
import { adminAgentRoutes } from './routes/admin/agents';
import { adminContentRoutes } from './routes/admin/content';
import { adminCoreRoutes } from './routes/admin/index';
import { adminKnowledgeBaseRoutes } from './routes/admin/knowledge-bases';
import { adminInfraRoutes } from './routes/admin/storage';
import { attachmentRoutes } from './routes/attachments';
import { wechatAuthRoutes } from './routes/auth';
import { billingRoutes, payNotifyRoutes } from './routes/billing';
import { chatRoutes } from './routes/chat';
import { conversationRoutes } from './routes/conversations';
import { publicRoutes } from './routes/public';

/** 全量 API 路由表（单一来源）：供 TanStack Start server routes 与进程内分发器共同使用。 */
export const apiRouteMap: ApiRouteMap = {
    ...publicRoutes,
    ...chatRoutes,
    ...conversationRoutes,
    ...attachmentRoutes,
    ...billingRoutes,
    ...payNotifyRoutes,
    ...wechatAuthRoutes,
    ...adminCoreRoutes,
    ...adminKnowledgeBaseRoutes,
    ...adminAgentRoutes,
    ...adminContentRoutes,
    ...adminInfraRoutes,
};
