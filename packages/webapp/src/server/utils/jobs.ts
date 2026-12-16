import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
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
                updatedAt: now,
            })
            .where(and(eq(backgroundJobs.id, candidate.id), claimableCondition(now)))
            .returning();
        return claimed ?? null;
    });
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
            .set({ status: nextStatus, leaseUntil: null, leaseToken: null, lastError: message.slice(0, 500), updatedAt: new Date() })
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
            updatedAt: now,
        })
        .where(and(eq(backgroundJobs.id, jobId), claimableCondition(now)))
        .returning();
    if (!claimed) return getJob(jobId);
    return executeClaimedJob(claimed);
}

/** 处理当前队列中可运行的指定类型任务；返回处理数量 */
export async function drainJobs(types?: string[], limit = 20): Promise<number> {
    let processed = 0;
    while (processed < limit) {
        const job = await claimNextJob(types);
        if (!job) break;
        await executeClaimedJob(job);
        processed += 1;
    }
    return processed;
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
