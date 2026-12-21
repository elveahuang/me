import { runCloseStaleOrdersTask } from './tasks/orders/close-stale';
import { closeDbClient } from './utils/db';
import { isTemplatePlaceholder, sha256Hex } from './utils/env';
import { drainJobs, purgeSettledJobs, recoverExpiredJobs } from './utils/jobs';
import { registerKnowledgeJobHandlers } from './utils/knowledge-jobs';
import { errorLogFields, logger } from './utils/logger';
import { closeRedisClient } from './utils/redis';
import { purgeExpiredUploadLedger } from './utils/storage';
import { readSystemSettings, setCurrentSystemSettings } from './utils/system-settings';

const SHUTDOWN_HOOKS_KEY = Symbol.for('me.shutdownHooks');
const SHUTDOWN_SIGNALS_KEY = Symbol.for('me.shutdownSignalsInstalled');
const SHUTDOWN_PROMISE_KEY = Symbol.for('me.shutdownPromise');
/** 关闭流程的总超时：单个钩子卡住（如渠道请求挂起）时也要保证进程按时退出，交给编排器重启 */
const SHUTDOWN_TIMEOUT_MS = 10_000;
/** 已结束（成功/失败）的后台任务保留时长，到期后由每日清理任务删除 */
const SETTLED_JOBS_RETENTION_DAYS = 7;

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

/**
 * 统一优雅关闭：先关闭 HTTP 入口并排空连接，再释放数据库/Redis 等资源。
 * 全程受 SHUTDOWN_TIMEOUT_MS 约束，超时后不再等待剩余钩子。
 */
export function runGracefulShutdown(signal: string): Promise<void> {
    const g = globalThis as unknown as Record<symbol, Promise<void> | undefined>;
    if (g[SHUTDOWN_PROMISE_KEY]) return g[SHUTDOWN_PROMISE_KEY];
    const promise = (async () => {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const hardStop = new Promise<void>((resolveStop) => {
            timeout = setTimeout(() => {
                logger.error('shutdown.timeout', { signal, timeoutMs: SHUTDOWN_TIMEOUT_MS });
                resolveStop();
            }, SHUTDOWN_TIMEOUT_MS);
            timeout.unref?.();
        });
        await Promise.race([
            (async () => {
                const hooks = [...getShutdownHooks().entries()];
                const httpHooks = hooks.filter(([, hook]) => hook.phase === 'http');
                const resourceHooks = hooks.filter(([, hook]) => hook.phase === 'resource');
                await Promise.allSettled(httpHooks.map(([, hook]) => Promise.resolve().then(() => hook.fn())));
                await Promise.allSettled(
                    resourceHooks.map(async ([name, hook]) => {
                        try {
                            await hook.fn();
                        } catch (error) {
                            logger.warn('shutdown.hook_failed', { hook: name, signal, ...errorLogFields(error) });
                        }
                    }),
                );
            })(),
            hardStop,
        ]);
        clearTimeout(timeout);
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

/** 系统设置首次载入最多等待时间：数据库故障时不能把 API 或 SSR 请求阻塞到连接超时（10s）才返回 */
const SETTINGS_LOAD_WAIT_MS = 1500;

/**
 * 限时等待系统设置载入：超时或失败时使用内建默认值继续服务，后台载入仍在继续。
 * API 路由与 SSR bootstrap 共用，避免首屏 SSR 在数据库故障时无上限等待。
 */
export async function ensureSettingsReadyCapped(waitMs = SETTINGS_LOAD_WAIT_MS): Promise<void> {
    if (settingsLoaded) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            ensureSystemSettingsLoaded().catch(() => undefined),
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, waitMs);
                timer.unref?.();
            }),
        ]);
    } finally {
        if (timer) clearTimeout(timer);
    }
}

/** better-auth 用它签名会话票据，短于这个长度就可以被离线枚举。 */
export const MIN_SECRET_LENGTH = 32;

/**
 * `.env.example` 历史版本随文件公开过的示例密钥指纹（SHA-256）。比对指纹而不是把明文再抄进源码；
 * 原样照抄示例值部署等于把签名密钥贴在门外。
 */
const KNOWN_EXAMPLE_SECRET_DIGESTS = new Set(['6c9f7be6ceb3587459f9224b46f6eb0c6d3725b43aeebe499f7faa081d936de0']);

export interface EnvAudit {
    /** 错误：生产环境阻塞启动 */
    errors: string[];
    /** 警告：只记录日志，不阻塞启动 */
    warnings: string[];
}

/**
 * 审计启动环境。只覆盖启动必需的三项配置；支付、微信登录、模型等凭据未配置时对应功能自动停用，不在此列。
 * 占位符与公开过的示例值一律按错误处理，不区分环境——开发环境由 runEnvGuard 降级为告警。
 */
export function auditEnv(env: NodeJS.ProcessEnv): EnvAudit {
    const errors: string[] = [];
    const warnings: string[] = [];
    const isProduction = env.NODE_ENV === 'production';

    const secret = env.BETTER_AUTH_SECRET?.trim() ?? '';
    if (!secret) {
        errors.push('BETTER_AUTH_SECRET 未设置（请用 openssl rand -base64 32 生成）');
    } else if (isTemplatePlaceholder(secret) || KNOWN_EXAMPLE_SECRET_DIGESTS.has(sha256Hex(secret))) {
        errors.push('BETTER_AUTH_SECRET 仍是占位符或 .env.example 里的示例值，请用 openssl rand -base64 32 重新生成（更换后已有登录会话全部失效）');
    } else if (secret.length < MIN_SECRET_LENGTH) {
        errors.push(`BETTER_AUTH_SECRET 只有 ${secret.length} 个字符，至少需要 ${MIN_SECRET_LENGTH} 个字符`);
    }

    const authUrl = env.BETTER_AUTH_URL?.trim() ?? '';
    if (!authUrl) {
        errors.push('BETTER_AUTH_URL 未设置（生产环境必须显式配置对外地址）');
    } else if (isTemplatePlaceholder(authUrl)) {
        errors.push('BETTER_AUTH_URL 是模板占位符，请填写实际的 http(s) 地址');
    } else {
        let parsed: URL | null = null;
        try {
            parsed = new URL(authUrl);
        } catch {
            parsed = null;
        }
        if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) {
            errors.push('BETTER_AUTH_URL 不是合法的 http(s) 地址');
        } else if (isProduction) {
            const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]' || parsed.hostname === '::1';
            if (parsed.protocol !== 'https:' && !isLoopback) {
                warnings.push('BETTER_AUTH_URL 使用 http://：会话 Cookie 不会带 Secure 标记，请确认 TLS 已在反向代理终止');
            }
            if (isLoopback) {
                warnings.push('BETTER_AUTH_URL 指向本机回环地址：来源校验与 Cookie 作用域都按该地址生效，请确认这是预期配置');
            }
        }
    }

    const postgresUrl = env.POSTGRES_URL?.trim() ?? '';
    if (!postgresUrl) {
        errors.push('POSTGRES_URL 未设置，服务无法连接数据库');
    } else if (isTemplatePlaceholder(postgresUrl)) {
        errors.push('POSTGRES_URL 是模板占位符，请填写实际的数据库连接串');
    } else {
        try {
            if (!/^postgres(ql)?:$/.test(new URL(postgresUrl).protocol)) errors.push('POSTGRES_URL 必须是 postgres:// 或 postgresql:// 连接串');
        } catch {
            errors.push('POSTGRES_URL 不是合法的连接串');
        }
    }

    return { errors, warnings };
}

function runEnvGuard() {
    const isProduction = process.env.NODE_ENV === 'production';
    const { errors, warnings } = auditEnv(process.env);
    for (const warning of warnings) logger.warn('env_guard.warning', { warning });
    if (errors.length) {
        if (isProduction) {
            logger.error('env_guard.failed', { errors });
            throw new Error('Insecure environment configuration, refusing to start in production');
        }
        logger.warn('env_guard.failed_dev_only', { errors });
        return;
    }
    if (isProduction && process.env.MOCK_PAY_ENABLED === 'true') {
        logger.warn('env_guard.mock_pay_enabled_in_production');
    }
}

/**
 * 未捕获异常后不再直接 exit(1)：先走统一关闭流程（停止接收新连接、排空在途请求、释放连接池），
 * 关闭卡住由 runGracefulShutdown 的总超时兜底，最终仍以非零码退出，让编排器重启。
 */
function exitAfterShutdown(event: string, error: unknown): void {
    logger.error(event, errorLogFields(error));
    void runGracefulShutdown(event).finally(() => process.exit(1));
}

function startProcessGuards() {
    process.on('uncaughtException', (err) => {
        if (isIgnorable(err)) {
            logger.warn('process.ignorable_uncaught_exception', { code: (err as { code?: string }).code });
            return;
        }
        exitAfterShutdown('process.uncaught_exception', err);
    });
    process.on('unhandledRejection', (reason) => {
        if (isIgnorable(reason)) {
            logger.warn('process.ignorable_unhandled_rejection', { code: (reason as { code?: string }).code });
            return;
        }
        exitAfterShutdown('process.unhandled_rejection', reason);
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

/**
 * 同一时刻只允许一次运行。定时任务的执行时间取决于外部依赖（支付渠道、嵌入供应商），
 * 对方挂起时上一轮还没返回，定时器不能把并发一轮轮叠上去。
 */
function runExclusively(name: string, task: () => Promise<unknown>): () => Promise<void> {
    let running = false;
    return async () => {
        if (running) {
            logger.warn('schedule.skipped_overlap', { task: name });
            return;
        }
        running = true;
        try {
            await task();
        } catch (error) {
            logger.error('schedule.task_failed', { task: name, ...errorLogFields(error) });
        } finally {
            running = false;
        }
    };
}

function startOrderCleanupSchedule() {
    const closeStaleOrders = runExclusively('orders.close_stale', runCloseStaleOrdersTask);
    // 每 15 分钟关闭一次超时未支付订单；启动后先跑一次，避免重启后要等满一个周期才回收，多实例幂等
    const initialTimer = setTimeout(() => void closeStaleOrders(), 30_000);
    initialTimer.unref?.();
    const timer = setInterval(() => void closeStaleOrders(), 15 * 60 * 1000);
    timer.unref?.();
}

function startJobWorkerSchedule() {
    const drain = runExclusively('jobs.drain', () => drainJobs());
    const purge = runExclusively('jobs.purge_settled', () => purgeSettledJobs(SETTLED_JOBS_RETENTION_DAYS));
    // 过期预签名台账：删除未登记上传的对象并回收预留配额。间隔取 10 分钟，对象最多多留一个周期
    const purgeUploads = runExclusively('storage.purge_upload_ledger', async () => {
        const expired = await purgeExpiredUploadLedger();
        if (expired > 0) logger.info('storage.upload_ledger_purged', { count: expired });
    });
    // 周期领取持久任务（支持重启恢复后的待处理任务与多实例竞争领取）
    const timer = setInterval(() => void drain(), 30_000);
    timer.unref?.();
    const purgeTimer = setInterval(() => void purge(), 24 * 60 * 60 * 1000);
    purgeTimer.unref?.();
    const uploadTimer = setInterval(() => void purgeUploads(), 10 * 60 * 1000);
    uploadTimer.unref?.();
}

function startSettingsRefreshSchedule() {
    // 系统设置载入后常驻进程内；多实例部署时，管理端在 A 实例改的设置要等 B 实例下一次刷新才生效。
    // 读取失败保留当前值，不让一次抖动把站点打回内建默认值。
    const timer = setInterval(() => {
        void readSystemSettings()
            .then((settings) => setCurrentSystemSettings(settings))
            .catch(() => undefined);
    }, 60_000);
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
    startSettingsRefreshSchedule();
    const recoveryTimer = setTimeout(() => {
        void recoverExpiredJobs()
            .then(() => drainJobs())
            .catch(() => undefined);
    }, 5000);
    recoveryTimer.unref?.();
}
