import { runCloseStaleOrdersTask } from './tasks/orders/close-stale';
import { closeDbClient } from './utils/db';
import { drainJobs, recoverExpiredJobs } from './utils/jobs';
import { registerKnowledgeJobHandlers } from './utils/knowledge-jobs';
import { errorLogFields, logger } from './utils/logger';
import { closeRedisClient } from './utils/redis';
import { readSystemSettings, setCurrentSystemSettings, SYSTEM_SETTINGS_DEFAULTS } from './utils/system-settings';

const SHUTDOWN_HOOKS_KEY = Symbol.for('me.shutdownHooks');
const SHUTDOWN_SIGNALS_KEY = Symbol.for('me.shutdownSignalsInstalled');
const SHUTDOWN_PROMISE_KEY = Symbol.for('me.shutdownPromise');

interface ShutdownHook {
    phase: 'http' | 'resource';
    fn: () => Promise<void> | void;
}

function getShutdownHooks(): Map<string, ShutdownHook> {
    const g = globalThis as unknown as Record<symbol, Map<string, ShutdownHook> | undefined>;
    if (!g[SHUTDOWN_HOOKS_KEY]) g[SHUTDOWN_HOOKS_KEY] = new Map();
    return g[SHUTDOWN_HOOKS_KEY];
}

export function registerShutdownHook(name: string, hook: ShutdownHook): void {
    getShutdownHooks().set(name, hook);
}

/** 统一优雅关闭：先关闭 HTTP 入口并排空连接，再释放数据库/Redis 等资源 */
export function runGracefulShutdown(signal: string): Promise<void> {
    const g = globalThis as unknown as Record<symbol, Promise<void> | undefined>;
    if (g[SHUTDOWN_PROMISE_KEY]) return g[SHUTDOWN_PROMISE_KEY];
    const promise = (async () => {
        const hooks = [...getShutdownHooks().entries()];
        const httpHooks = hooks.filter(([, hook]) => hook.phase === 'http');
        const resourceHooks = hooks.filter(([, hook]) => hook.phase === 'resource');
        await Promise.allSettled(httpHooks.map(([, hook]) => Promise.resolve(hook.fn())));
        await Promise.allSettled(
            resourceHooks.map(async ([name, hook]) => {
                try {
                    await hook.fn();
                } catch (error) {
                    logger.warn('shutdown.hook_failed', { hook: name, signal, ...errorLogFields(error) });
                }
            }),
        );
    })();
    g[SHUTDOWN_PROMISE_KEY] = promise;
    return promise;
}

/** 全局只安装一次信号处理；serve.mjs 仅需通过 registerShutdownHook 注册 HTTP 关闭 */
export function installShutdownSignalHandlers(): void {
    const g = globalThis as unknown as Record<symbol, boolean | undefined>;
    if (g[SHUTDOWN_SIGNALS_KEY]) return;
    g[SHUTDOWN_SIGNALS_KEY] = true;
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
        process.once(signal, () => {
            void runGracefulShutdown(signal).finally(() => process.exit(0));
        });
    }
}

const BOOTSTRAPPED_KEY = '__ME_SERVER_BOOTSTRAPPED__';
const IGNORABLE_CODES = new Set(['EPIPE', 'ECONNRESET', 'ERR_STREAM_PREMATURE_CLOSE', 'ERR_HTTP_HEADERS_SENT', 'ABORT_ERR', 'ERR_STREAM_DESTROYED']);

function isIgnorable(err: unknown): boolean {
    let node: unknown = err;
    for (let depth = 0; node && depth < 5; depth += 1) {
        const code = (node as { code?: unknown }).code;
        if (typeof code === 'string' && IGNORABLE_CODES.has(code)) return true;
        node = (node as { cause?: unknown }).cause;
    }
    return false;
}

let settingsLoaded = false;
let settingsPromise: Promise<void> | null = null;
let lastSettingsAttempt = 0;
const SETTINGS_RETRY_INTERVAL_MS = 15_000;

/** 启动时把系统基础设置载入进程内状态；数据库不可用时回退静态默认值，后续请求可重试。 */
export async function ensureSystemSettingsLoaded(): Promise<void> {
    if (settingsLoaded) return;
    const now = Date.now();
    if (!settingsPromise && now - lastSettingsAttempt < SETTINGS_RETRY_INTERVAL_MS) return;
    if (!settingsPromise) {
        lastSettingsAttempt = now;
        settingsPromise = readSystemSettings()
            .then((settings) => {
                setCurrentSystemSettings(settings);
                settingsLoaded = true;
            })
            .catch((error) => {
                logger.warn('settings.load_failed', errorLogFields(error));
            })
            .finally(() => {
                settingsPromise = null;
            });
    }
    await settingsPromise;
}

export function resetSystemSettingsLoadState() {
    settingsLoaded = false;
    lastSettingsAttempt = 0;
}

/** better-auth 用它签名会话票据，短于这个长度就可以被离线枚举。 */
export const MIN_SECRET_LENGTH = 32;

export interface EnvAudit {
    /** 错误，会阻塞启动 */
    errors: string[];
    /** 警告，不阻塞启动 */
    warnings: string[];
}

function auditEnv(env: NodeJS.ProcessEnv): EnvAudit {
    const errors: string[] = [];
    const warnings: string[] = [];

    const secret: string | undefined = env.BETTER_AUTH_SECRET?.trim();
    if (!secret?.trim()) {
        errors.push('BETTER_AUTH_SECRET 未设置（请用 openssl rand -base64 32 生成）');
    } else if (secret && secret.length < MIN_SECRET_LENGTH) {
        errors.push(`BETTER_AUTH_SECRET 只有 ${secret.length} 字符，至少需要 ${MIN_SECRET_LENGTH} 字符`);
    }

    if (!env.BETTER_AUTH_URL?.trim()) {
        errors.push('BETTER_AUTH_URL 未设置（生产环境必须显式配置对外地址）');
    }

    if (!env.POSTGRES_URL?.trim()) {
        errors.push('POSTGRES_URL 未设置，服务会回落到 server/utils/db.ts 里写死的 postgres://postgres:postgres@localhost:5432/ee');
    }

    return { errors, warnings };
}

function runEnvGuard() {
    const isProduction = process.env.NODE_ENV === 'production';
    const { errors, warnings } = auditEnv(process.env);
    for (const warning of warnings) logger.warn('env_guard.warning', { warning });
    if (!errors.length) {
        if (isProduction && process.env.MOCK_PAY_ENABLED === 'true') {
            logger.warn('env_guard.mock_pay_enabled_in_production');
        }
        return;
    }
    if (isProduction) {
        logger.error('env_guard.failed', { errors });
        throw new Error('Insecure environment configuration, refusing to start in production');
    }
    logger.warn('env_guard.failed_dev_only', { errors });
}

function startProcessGuards() {
    process.on('uncaughtException', (err) => {
        if (isIgnorable(err)) {
            logger.warn('process.ignorable_uncaught_exception', { code: (err as { code?: string }).code });
            return;
        }
        logger.error('process.uncaught_exception', errorLogFields(err));
        process.exit(1);
    });
    process.on('unhandledRejection', (reason) => {
        if (isIgnorable(reason)) {
            logger.warn('process.ignorable_unhandled_rejection', { code: (reason as { code?: string }).code });
            return;
        }
        logger.error('process.unhandled_rejection', errorLogFields(reason));
        process.exit(1);
    });
    registerShutdownHook('db:close', {
        phase: 'resource',
        fn: () => closeDbClient(),
    });
    registerShutdownHook('redis:close', {
        phase: 'resource',
        fn: () => closeRedisClient(),
    });
    installShutdownSignalHandlers();
}

function startOrderCleanupSchedule() {
    // 每 15 分钟关闭一次超时未支付订单；Node 进程存活期间定时执行，多实例幂等。
    const intervalMs = 15 * 60 * 1000;
    const timer = setInterval(() => {
        void runCloseStaleOrdersTask().catch((error) => logger.error('tasks.orders_close_stale_failed', errorLogFields(error)));
    }, intervalMs);
    timer.unref?.();
}

function startJobWorkerSchedule() {
    // 周期领取持久任务（支持重启恢复后的待处理任务与多实例竞争领取）
    const timer = setInterval(() => {
        void drainJobs().catch((error) => logger.error('jobs.periodic_drain_failed', errorLogFields(error)));
    }, 30_000);
    timer.unref?.();
}

export function runBootstrap() {
    const g = globalThis as unknown as Record<string, unknown>;
    if (g[BOOTSTRAPPED_KEY]) return;
    g[BOOTSTRAPPED_KEY] = true;
    registerKnowledgeJobHandlers();
    runEnvGuard();
    startProcessGuards();
    void ensureSystemSettingsLoaded();
    startOrderCleanupSchedule();
    startJobWorkerSchedule();
    const recoveryTimer = setTimeout(() => {
        void recoverExpiredJobs()
            .then(() => drainJobs())
            .catch(() => undefined);
    }, 5000);
    recoveryTimer.unref?.();
    void SYSTEM_SETTINGS_DEFAULTS;
}
