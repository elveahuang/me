import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { backgroundJobs, type BackgroundJob } from '../db/schema';
import { withRequestContextless } from '../request-context';
import { db } from './db';
import { logger } from './logger';

/**
 * 持久化后台任务（background_jobs 表）。
 *
 * - HTTP 路由只入队并返回任务信息，不在请求处理器里 `void asyncFn()`；
 * - worker 通过租约（leaseUntil）+ 唯一 leaseToken 领取任务，
 *   续租/完成/失败写入均带 leaseToken 条件，防止租约过期被其他实例接管后旧 worker 覆盖状态；
 * - 任务执行前切离请求 AsyncLocalStorage 上下文，避免携带 Request 对象。
 */

export interface EnqueueJobInput {
    type: string;
    payload: Record<string, unknown>;
    maxAttempts?: number;
}

export interface JobHandlerContext {
    job: BackgroundJob;
    payload: Record<string, unknown>;
    /** 为正在执行的任务续租（默认租约 5 分钟），返回是否仍持有租约 */
    renew: (leaseMs?: number) => Promise<boolean>;
}

export const JOB_LEASE_MS = 5 * 60 * 1000;
const DEFAULT_MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_BASE_MS = 2_000;
const RETRY_BACKOFF_MAX_MS = 60_000;
const PURGE_BATCH_SIZE = 500;

type JobHandler = (ctx: JobHandlerContext) => Promise<Record<string, unknown> | void>;

const handlers = new Map<string, JobHandler>();

export function registerJobHandler(type: string, handler: JobHandler): void {
    handlers.set(type, handler);
}

export async function enqueueJob(input: EnqueueJobInput): Promise<BackgroundJob> {
    const [row] = await db
        .insert(backgroundJobs)
        .values({
            id: randomUUID(),
            type: input.type,
            payload: input.payload,
            status: 'pending',
            attempts: 0,
            maxAttempts: input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
        })
        .returning();
    if (!row) throw new Error(`入队后台任务失败: ${input.type}`);
    return row;
}

export async function getJob(jobId: string): Promise<BackgroundJob | null> {
    const [row] = await db.select().from(backgroundJobs).where(eq(backgroundJobs.id, jobId)).limit(1);
    return row ?? null;
}

const claimableCondition = (now = new Date()) =>
    and(
        sql`${backgroundJobs.attempts} < ${backgroundJobs.maxAttempts}`,
        or(
            eq(backgroundJobs.status, 'pending'),
            and(eq(backgroundJobs.status, 'running'), or(isNull(backgroundJobs.leaseUntil), lte(backgroundJobs.leaseUntil, now))),
        ),
        // 失败重试要等退避时间过去
        or(isNull(backgroundJobs.nextRunAt), lte(backgroundJobs.nextRunAt, now)),
    );

/**
 * 原子领取一条可运行任务：pending 或租约过期的 running，且未达最大尝试次数。
 * 在事务内用 FOR UPDATE SKIP LOCKED 选中再更新，避免并发 worker 选中同一行或漏掉可领取任务；
 * 领取即生成 leaseToken 并 attempts + 1。
 */
async function claimNextJob(types?: string[]): Promise<BackgroundJob | null> {
    const now = new Date();
    const where = types?.length ? and(claimableCondition(now), sql`${backgroundJobs.type} in ${types}`) : claimableCondition(now);
    return db.transaction(async (tx) => {
        const [candidate] = await tx
            .select({ id: backgroundJobs.id })
            .from(backgroundJobs)
            .where(where)
            .orderBy(asc(backgroundJobs.createdAt), asc(backgroundJobs.id))
            .limit(1)
            .for('update', { skipLocked: true });
        if (!candidate) return null;
        const [claimed] = await tx
            .update(backgroundJobs)
            .set({
                status: 'running',
                attempts: sql`${backgroundJobs.attempts} + 1`,
                leaseUntil: new Date(now.getTime() + JOB_LEASE_MS),
                leaseToken: randomUUID(),
                nextRunAt: null,
                updatedAt: now,
            })
            .where(and(eq(backgroundJobs.id, candidate.id), claimableCondition(now)))
            .returning();
        return claimed ?? null;
    });
}

/** 失败重试的退避间隔：2 秒起按尝试次数指数增长，上限 60 秒，供应商限流之类的瞬时故障不会被立刻再领取一次 */
export function retryBackoffMs(attempts: number): number {
    return Math.min(RETRY_BACKOFF_MAX_MS, RETRY_BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

/** 执行一条已领取的任务（持有 leaseToken）；租约丢失后不再覆盖任务状态 */
async function executeClaimedJob(job: BackgroundJob): Promise<BackgroundJob | null> {
    const token = job.leaseToken ?? '';
    if (!token) return getJob(job.id);
    const ownsLease = () => and(eq(backgroundJobs.id, job.id), eq(backgroundJobs.leaseToken, token), eq(backgroundJobs.status, 'running'));

    const handler = handlers.get(job.type);
    if (!handler) {
        const [failed] = await db
            .update(backgroundJobs)
            .set({ status: 'failed', lastError: `未知任务类型: ${job.type}`, leaseUntil: null, leaseToken: null, updatedAt: new Date() })
            .where(ownsLease())
            .returning();
        return failed ?? getJob(job.id);
    }

    try {
        const result = await withRequestContextless(() =>
            handler({
                job,
                payload: job.payload ?? {},
                renew: async (leaseMs = JOB_LEASE_MS) => {
                    const [renewed] = await db
                        .update(backgroundJobs)
                        .set({ leaseUntil: new Date(Date.now() + leaseMs), updatedAt: new Date() })
                        .where(ownsLease())
                        .returning({ id: backgroundJobs.id });
                    return Boolean(renewed);
                },
            }),
        );
        const [succeeded] = await db
            .update(backgroundJobs)
            .set({
                status: 'succeeded',
                leaseUntil: null,
                leaseToken: null,
                lastError: null,
                nextRunAt: null,
                result: result ?? null,
                updatedAt: new Date(),
            })
            .where(ownsLease())
            .returning();
        if (!succeeded) {
            logger.warn('jobs.lease_lost_before_complete', { jobId: job.id, type: job.type });
            return getJob(job.id);
        }
        return succeeded;
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const nextStatus = job.attempts >= job.maxAttempts ? 'failed' : 'pending';
        const [updated] = await db
            .update(backgroundJobs)
            .set({
                status: nextStatus,
                leaseUntil: null,
                leaseToken: null,
                lastError: message.slice(0, 500),
                nextRunAt: nextStatus === 'pending' ? new Date(Date.now() + retryBackoffMs(job.attempts)) : null,
                updatedAt: new Date(),
            })
            .where(ownsLease())
            .returning();
        if (!updated) {
            logger.warn('jobs.lease_lost_before_failure', { jobId: job.id, type: job.type });
            return getJob(job.id);
        }
        if (nextStatus === 'failed') {
            logger.error('jobs.failed', { jobId: job.id, type: job.type, attempts: job.attempts, errorMessage: message.slice(0, 500) });
        } else {
            logger.warn('jobs.retry', { jobId: job.id, type: job.type, attempts: job.attempts, errorMessage: message.slice(0, 500) });
        }
        return updated;
    }
}

/** 立即执行指定任务（供刚入队的 pending 任务调用）；已领取或不存在则返回当前行 */
export async function runJob(jobId: string): Promise<BackgroundJob | null> {
    const now = new Date();
    const [claimed] = await db
        .update(backgroundJobs)
        .set({
            status: 'running',
            attempts: sql`${backgroundJobs.attempts} + 1`,
            leaseUntil: new Date(now.getTime() + JOB_LEASE_MS),
            leaseToken: randomUUID(),
            nextRunAt: null,
            updatedAt: now,
        })
        .where(and(eq(backgroundJobs.id, jobId), claimableCondition(now)))
        .returning();
    if (!claimed) return getJob(jobId);
    return executeClaimedJob(claimed);
}

let draining = false;
let drainRequested = false;

async function drainOnce(types?: string[], limit = 20): Promise<number> {
    let processed = 0;
    while (processed < limit) {
        const job = await claimNextJob(types);
        if (!job) break;
        await executeClaimedJob(job);
        processed += 1;
    }
    return processed;
}

/**
 * 处理当前队列中可运行的指定类型任务；返回处理数量。
 * 同一进程内同时只跑一个 drain：定时器、入队后的即时调度与启动恢复共用这一个闸门，
 * 否则一次耗时的文档嵌入还没结束，下一个 30 秒周期又开一轮， embedding 并发全压在供应商上。
 * 执行期间又来了新的调度请求只记一个标记：当前这轮结束后不带类型再跑一轮（全量 drain 覆盖带类型的请求）。
 */
export async function drainJobs(types?: string[], limit = 20): Promise<number> {
    if (draining) {
        drainRequested = true;
        return 0;
    }
    draining = true;
    try {
        let processed = 0;
        let scope: string[] | undefined = types;
        do {
            drainRequested = false;
            processed += await drainOnce(scope, limit);
            scope = undefined;
        } while (drainRequested);
        return processed;
    } finally {
        draining = false;
    }
}

/**
 * 清理已结束（成功/失败）且超过保留期的任务记录，返回删除数量；进行中的任务不受影响。
 * 分批删除，避免一次事务锁住太多行。
 */
export async function purgeSettledJobs(retentionDays = 7): Promise<number> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    const settled = and(inArray(backgroundJobs.status, ['succeeded', 'failed']), lt(backgroundJobs.updatedAt, cutoff))!;
    let purged = 0;
    // 上限防止清理本身变成常驻循环；剩余部分留给下一次定时清理
    for (let round = 0; round < 20; round += 1) {
        const deleted = await db
            .delete(backgroundJobs)
            .where(sql`${backgroundJobs.id} IN (SELECT id FROM ${backgroundJobs} WHERE ${settled} LIMIT ${PURGE_BATCH_SIZE})`)
            .returning({ id: backgroundJobs.id });
        purged += deleted.length;
        if (deleted.length < PURGE_BATCH_SIZE) break;
    }
    return purged;
}

/** 启动时恢复：租约过期且超过最大尝试次数的任务标 failed，其余重置 pending 等待重新领取 */
export async function recoverExpiredJobs(): Promise<number> {
    const now = new Date();
    const stale = await db
        .select({ id: backgroundJobs.id, attempts: backgroundJobs.attempts, maxAttempts: backgroundJobs.maxAttempts })
        .from(backgroundJobs)
        .where(and(eq(backgroundJobs.status, 'running'), or(isNull(backgroundJobs.leaseUntil), lte(backgroundJobs.leaseUntil, now))));
    let count = 0;
    for (const job of stale) {
        // 更新必须带原租约条件：select 与 update 之间该任务可能已被其他 worker 重新领取，
        // 只按 id 更新会把刚领取的 running 行错改回 pending/failed。
        const stillStale = and(
            eq(backgroundJobs.id, job.id),
            eq(backgroundJobs.status, 'running'),
            eq(backgroundJobs.attempts, job.attempts),
            or(isNull(backgroundJobs.leaseUntil), lte(backgroundJobs.leaseUntil, now)),
        );
        const [updated] =
            job.attempts >= job.maxAttempts
                ? await db
                      .update(backgroundJobs)
                      .set({ status: 'failed', leaseUntil: null, leaseToken: null, lastError: '任务租约过期且已达最大重试次数', updatedAt: new Date() })
                      .where(stillStale)
                      .returning({ id: backgroundJobs.id })
                : await db
                      .update(backgroundJobs)
                      .set({ status: 'pending', leaseUntil: null, leaseToken: null, updatedAt: new Date() })
                      .where(stillStale)
                      .returning({ id: backgroundJobs.id });
        if (updated) count += 1;
    }
    return count;
}

/** 轻量调度：不阻塞进程退出，任务入队后可立即在进程内执行一次 */
export function scheduleJobDrain(types?: string[]): void {
    const timer = setTimeout(() => {
        void drainJobs(types).catch((error) =>
            logger.error('jobs.drain_failed', { types: types ?? [], errorMessage: (error as Error)?.message || String(error) }),
        );
    }, 0);
    timer.unref?.();
}
