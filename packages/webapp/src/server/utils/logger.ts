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

function write(level: LogLevel, message: string, fields?: Record<string, unknown>): void {
    if (LEVEL_WEIGHT[level] < currentThreshold()) return;
    const line = JSON.stringify({
        ...(fields ?? {}),
        ts: new Date().toISOString(),
        level,
        msg: message,
    });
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
