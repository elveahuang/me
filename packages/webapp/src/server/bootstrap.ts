import { runCloseStaleOrdersTask } from './tasks/orders/close-stale';
import { closeDbClient } from './utils/db';
import { auditEnv } from './utils/env-guard';
import { readSystemSettings, setCurrentSystemSettings, SYSTEM_SETTINGS_DEFAULTS } from './utils/system-settings';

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
                console.warn('[site-settings] 载入系统设置失败，回退静态默认值', error);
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

function runEnvGuard() {
    const isProduction = process.env.NODE_ENV === 'production';
    const { problems, warnings } = auditEnv(process.env);
    for (const warning of warnings) console.warn(`[env-guard] ${warning}`);
    if (!problems.length) {
        if (isProduction && process.env.MOCK_PAY_ENABLED === 'true') {
            console.warn('[env-guard] 生产环境已开启 MOCK_PAY_ENABLED，模拟支付会绕过真实收款，请确认这是有意行为');
        }
        return;
    }
    const message = `环境变量校验未通过：\n- ${problems.join('\n- ')}`;
    if (isProduction) {
        console.error(message);
        throw new Error('Insecure environment configuration, refusing to start in production');
    }
    console.warn(`[env-guard] ${message}\n（开发环境仅告警，生产环境会拒绝启动）`);
}

function startProcessGuards() {
    process.on('uncaughtException', (err) => {
        if (isIgnorable(err)) {
            console.warn('[uncaughtException] 连接已断开，已忽略:', (err as { code?: string }).code);
            return;
        }
        console.error('[uncaughtException] 未预期异常，进程即将退出:', err);
        process.exit(1);
    });
    process.on('unhandledRejection', (reason) => {
        if (isIgnorable(reason)) {
            console.warn('[unhandledRejection] 连接已断开，已忽略:', (reason as { code?: string }).code);
            return;
        }
        console.error('[unhandledRejection] 未处理的 Promise 拒绝，进程即将退出:', reason);
        process.exit(1);
    });
    for (const signal of ['SIGTERM', 'SIGINT'] as const) {
        process.once(signal, () => {
            void closeDbClient()
                .catch((error) => console.warn('Fail to Close DataSource Pool:', (error as Error)?.message || error))
                .finally(() => process.exit(0));
        });
    }
}

function startOrderCleanupSchedule() {
    // 原 Nitro scheduledTasks 每 15 分钟触发一次；Node 进程存活期间定时执行，多实例幂等。
    const intervalMs = 15 * 60 * 1000;
    const timer = setInterval(() => {
        void runCloseStaleOrdersTask().catch((error) => console.error('[tasks] orders:close-stale 执行失败:', error));
    }, intervalMs);
    timer.unref?.();
}

export function runBootstrap() {
    const g = globalThis as unknown as Record<string, unknown>;
    if (g[BOOTSTRAPPED_KEY]) return;
    g[BOOTSTRAPPED_KEY] = true;
    runEnvGuard();
    startProcessGuards();
    void ensureSystemSettingsLoaded();
    startOrderCleanupSchedule();
    void SYSTEM_SETTINGS_DEFAULTS;
}
