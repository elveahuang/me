import { getCurrentRequestId } from '../request-context';

/**
 * 轻量结构化日志：统一 JSON 行输出（requestId / method / path / status / durationMs 等），
 * 生产环境按 LOG_LEVEL（debug|info|warn|error，默认 info）过滤，避免零散 console 难以检索。
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function currentThreshold(): number {
    const configured = (process.env.LOG_LEVEL ?? '').trim().toLowerCase() as LogLevel;
    if (configured in LEVEL_WEIGHT) return LEVEL_WEIGHT[configured];
    return process.env.NODE_ENV === 'test' ? LEVEL_WEIGHT.warn : LEVEL_WEIGHT.info;
}

/**
 * 把任意字段值变为可 JSON 序列化的安全值：
 * - BigInt → 十进制字符串（JSON.stringify 遇 BigInt 直接抛 TypeError）；
 * - Error → 消息；
 * - 循环引用 / 深度过深 → 占位串。
 * 日志本身绝不能因为某条业务日志里带了个 BigInt 或自引用对象而把请求打崩。
 */
function toLoggable(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'symbol') return undefined;
    if (value instanceof Error) return value.message;
    if (depth >= 4) return '[TooDeep]';
    if (typeof value === 'object') {
        if (seen.has(value)) return '[Circular]';
        seen.add(value);
        if (Array.isArray(value)) return value.slice(0, 50).map((item) => toLoggable(item, depth + 1, seen));
        if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'Invalid Date' : value.toISOString();
        const out: Record<string, unknown> = {};
        for (const [key, item] of Object.entries(value)) {
            const safe = toLoggable(item, depth + 1, seen);
            if (safe !== undefined) out[key] = safe;
        }
        return out;
    }
    return String(value);
}

function write(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] < currentThreshold()) return;
    const contextRequestId = getCurrentRequestId();
    let line: string;
    try {
        const normalizedFields = (fields ? (toLoggable(fields) as Record<string, unknown>) : {}) ?? {};
        line = JSON.stringify({
            ...(contextRequestId && !('requestId' in normalizedFields) ? { requestId: contextRequestId } : {}),
            ...normalizedFields,
            ts: new Date().toISOString(),
            level,
            msg: message,
        });
    } catch (error) {
        line = JSON.stringify({
            ...(contextRequestId ? { requestId: contextRequestId } : {}),
            ts: new Date().toISOString(),
            level,
            msg: message,
            serializeError: String(error),
        });
    }
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.log(line);
}

/** 把 Error 归一成可 JSON 序列化的日志字段；非 Error 仅保留字符串化消息 */
export function errorLogFields(error: unknown): Record<string, unknown> {
    if (error instanceof Error) {
        return {
            errorName: error.name,
            errorMessage: error.message,
            ...(error.stack ? { errorStack: error.stack } : {}),
        };
    }
    return { errorMessage: typeof error === 'string' ? error : String(error) };
}

export const logger = {
    debug: (message: string, fields?: Record<string, unknown>) => write('debug', message, fields),
    info: (message: string, fields?: Record<string, unknown>) => write('info', message, fields),
    warn: (message: string, fields?: Record<string, unknown>) => write('warn', message, fields),
    error: (message: string, fields?: Record<string, unknown>) => write('error', message, fields),
};

export interface RequestLogFields {
    requestId: string;
    method: string;
    path: string;
    status: number;
    durationMs: number;
    userId?: string;
}

export function logApiRequest(fields: RequestLogFields): void {
    const level: LogLevel = fields.status >= 500 ? 'error' : fields.status >= 400 ? 'warn' : 'info';
    write(level, 'api.request', { ...fields });
}
