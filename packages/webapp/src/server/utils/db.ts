import { drizzle } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import * as schema from '../db/schema';
import './process-tz';

/**
 * 不内置任何默认连接串。未配置 POSTGRES_URL 时 postgres.js 只会在真正发起查询时才报连接失败，
 * 启动期与冒烟测试（无数据库环境）导入本模块不受影响；生产环境缺失由 bootstrap 的 runEnvGuard 拒绝启动。
 */
const connectionString = process.env.POSTGRES_URL?.trim() || undefined;

function envInt(name: string, fallback: number): number {
    const raw = Number(process.env[name]);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

// 连接池与查询超时：默认上限 10 连接，慢查询/锁等待按 statement_timeout 收口，避免拖垮进程
// postgres.js 类型要求字符串，但运行时接受 undefined（退回 PGHOST/PGUSER 等标准变量）
const client: Sql = postgres(connectionString as string, {
    prepare: false,
    max: envInt('DB_POOL_MAX', 10),
    idle_timeout: envInt('DB_IDLE_TIMEOUT_SEC', 30),
    connect_timeout: envInt('DB_CONNECT_TIMEOUT_SEC', 10),
    connection: {
        statement_timeout: envInt('DB_STATEMENT_TIMEOUT_MS', 30_000),
        // 与 process-tz.ts 配对：now() 等数据库侧生成的值按 UTC 写入不带时区的列，读出时与进程时区一致
        TimeZone: 'UTC',
    },
});

export const db = drizzle(client, { schema });

/**
 * 关闭数据库连接池
 */
export async function closeDbClient(): Promise<void> {
    await client.end();
}
