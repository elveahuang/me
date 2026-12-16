import { drizzle } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import * as schema from '../db/schema';

const connectionString = process.env.POSTGRES_URL || 'postgres://postgres:postgres@localhost:5432/ee';

function envInt(name: string, fallback: number): number {
    const raw = Number(process.env[name]);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

// 连接池与查询超时：默认上限 10 连接，慢查询/锁等待按 statement_timeout 收口，避免拖垮进程
const client: Sql = postgres(connectionString, {
    prepare: false,
    max: envInt('DB_POOL_MAX', 10),
    idle_timeout: envInt('DB_IDLE_TIMEOUT_SEC', 30),
    connect_timeout: envInt('DB_CONNECT_TIMEOUT_SEC', 10),
    connection: {
        statement_timeout: envInt('DB_STATEMENT_TIMEOUT_MS', 30_000),
    },
});

export const db = drizzle(client, { schema });

/**
 * 关闭数据库连接池
 */
export async function closeDbClient(): Promise<void> {
    await client.end();
}
