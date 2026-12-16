import { closeStalePendingOrders } from '../../utils/billing';

/**
 * 定时关闭超时未支付的 pending 订单。
 *
 * 任务本身幂等（只关渠道确认 NOTPAY/CLOSED 的单），
 * 多实例部署下重复执行不会造成状态错乱。
 *
 * 周期调度由 server/bootstrap.ts 的 startOrderCleanupSchedule() 负责。
 */
export const ORDERS_CLOSE_STALE_TASK_NAME = 'orders:close-stale';

export async function runCloseStaleOrdersTask(): Promise<{ closedCount: number }> {
    // 阈值统一走 closeStalePendingOrders 默认的 ORDER_TTL_MS
    const closedCount = await closeStalePendingOrders();
    return { closedCount };
}
