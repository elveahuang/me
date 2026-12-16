import { and, asc, count, eq, sql } from 'drizzle-orm';
import type { Provider } from '../db/schema';
import { kbChunks, kbDocuments, knowledgeBases, providers } from '../db/schema';
import { db } from './db';
import { embedTexts, INDEX_EMBED_BUDGET_MS, toPgVectorLiteral } from './embedding';
import { createApiError } from './errors';
import { enqueueJob, registerJobHandler, scheduleJobDrain, type JobHandlerContext } from './jobs';
import { errorLogFields, logger } from './logger';

/**
 * 知识库后台任务处理器（文档嵌入 / KB 重建索引）。
 * 任务通过 background_jobs 表持久化；HTTP 路由只负责入队，worker 在无请求上下文中执行。
 */

export const JOB_KB_EMBED_DOCUMENT = 'kb:embed-document';
export const JOB_KB_REINDEX = 'kb:reindex';

export const EMBED_BATCH_SIZE = 16;
const SCAN_PAGE_SIZE = 200;

async function writeEmbeddings(rows: { id: string; embedding: number[] }[]) {
    const valid = rows.filter((r) => r.embedding.length > 0);
    if (!valid.length) return;
    await db.execute(sql`
        update ${kbChunks} as t
        set embedding = v.embedding
        from (values ${sql.join(
            valid.map((r) => sql`(${r.id}::text, ${toPgVectorLiteral(r.embedding)}::vector)`),
            sql`, `,
        )}) as v(id, embedding)
        where t.id = v.id
    `);
}

export async function resolveKbEmbeddingProvider(kb: { embeddingProviderId: string | null }): Promise<Provider | undefined> {
    let provider: Provider | undefined;
    if (kb.embeddingProviderId) {
        [provider] = await db.select().from(providers).where(eq(providers.id, kb.embeddingProviderId));
    }
    if (!provider) {
        const rows = await db.select().from(providers).where(eq(providers.enabled, true));
        provider = rows.find((p) => p.isDefault) ?? rows[0];
    }
    return provider;
}

/** 为文档分块生成向量并更新文档状态；可由任务处理器直接调用 */
export async function embedDocumentChunks(
    docId: string,
    kbId: string,
    model: string,
    provider: Provider,
    chunks: { id: string; content: string }[],
    ctx?: Pick<JobHandlerContext, 'renew'>,
): Promise<{ embedded: number; failed: number }> {
    const embedDeadline = AbortSignal.timeout(INDEX_EMBED_BUDGET_MS);
    let embedded = 0;
    let failedBatches = 0;
    let leaseLost = false;
    try {
        for (let i = 0; i < chunks.length; i += EMBED_BATCH_SIZE) {
            if (embedDeadline.aborted) {
                logger.warn('knowledge.embed_budget_exhausted', { docId, kbId, offset: i, budgetMs: INDEX_EMBED_BUDGET_MS });
                break;
            }
            const hasLease = (await ctx?.renew()) ?? true;
            if (!hasLease) {
                logger.warn('knowledge.embed_lease_lost', { docId, kbId, offset: i });
                leaseLost = true;
                break;
            }
            const batch = chunks.slice(i, i + EMBED_BATCH_SIZE);
            try {
                const batchVectors = await embedTexts(
                    provider,
                    model,
                    batch.map((b) => b.content),
                    embedDeadline,
                );
                const rows = batch.map((item, j) => ({ id: item.id, embedding: batchVectors[j] ?? [] })).filter((r) => r.embedding.length > 0);
                await writeEmbeddings(rows);
                embedded += rows.length;
            } catch (error) {
                failedBatches += 1;
                logger.warn('knowledge.embed_batch_failed', { kbId, docId, offset: i, ...errorLogFields(error) });
            }
        }
        // 租约已失效说明任务可能被其他 worker 接管，不能再用本 worker 的进度覆盖文档状态
        if (leaseLost) return { embedded, failed: failedBatches };
        const finalStatus = chunks.length > 0 && embedded === 0 && failedBatches > 0 ? 'failed' : 'ready';
        await db.update(kbDocuments).set({ status: finalStatus }).where(eq(kbDocuments.id, docId));
        return { embedded, failed: failedBatches };
    } catch (error) {
        logger.error('knowledge.embed_document_failed', { docId, kbId, ...errorLogFields(error) });
        await db
            .update(kbDocuments)
            .set({ status: 'failed' })
            .where(eq(kbDocuments.id, docId))
            .catch(() => {});
        throw error;
    }
}

export interface ReindexJobResult {
    ok: boolean;
    providerName: string;
    total: number;
    updated: number;
    failed: number;
    lastError: string | null;
}

export async function runKbReindex(
    kb: { id: string; name: string; embeddingModel: string; embeddingProviderId: string | null },
    ctx?: Pick<JobHandlerContext, 'renew'>,
): Promise<ReindexJobResult> {
    const provider = await resolveKbEmbeddingProvider(kb);
    if (!provider) {
        throw createApiError({ statusCode: 400, statusMessage: '没有可用的嵌入供应商，请先在「模型供应商」中配置' });
    }

    const [totalRow] = await db.select({ n: count() }).from(kbChunks).where(eq(kbChunks.kbId, kb.id));
    const total = Number(totalRow?.n ?? 0);

    let updated = 0;
    let failed = 0;
    let lastError: string | null = null;
    const embedDeadline = AbortSignal.timeout(INDEX_EMBED_BUDGET_MS);
    let outOfBudget = false;
    let leaseLost = false;
    let cursor: { createdAt: string; id: string } | null = null;

    while (!outOfBudget) {
        if (embedDeadline.aborted) {
            outOfBudget = true;
            break;
        }
        const hasLease = (await ctx?.renew()) ?? true;
        if (!hasLease) {
            logger.warn('knowledge.reindex_lease_lost', { kbId: kb.id, updated, total });
            leaseLost = true;
            break;
        }
        const conditions = [eq(kbChunks.kbId, kb.id)];
        if (cursor) conditions.push(sql`(${kbChunks.createdAt}, ${kbChunks.id}) > (${cursor.createdAt}::timestamptz, ${cursor.id}::text)`);

        const page = await db
            .select({ id: kbChunks.id, content: kbChunks.content, createdAt: kbChunks.createdAt })
            .from(kbChunks)
            .where(and(...conditions))
            .orderBy(asc(kbChunks.createdAt), asc(kbChunks.id))
            .limit(SCAN_PAGE_SIZE);
        if (!page.length) break;
        const last = page[page.length - 1]!;
        cursor = { createdAt: last.createdAt.toISOString(), id: last.id };

        for (let i = 0; i < page.length; i += EMBED_BATCH_SIZE) {
            if (embedDeadline.aborted) {
                outOfBudget = true;
                break;
            }
            const batch = page.slice(i, i + EMBED_BATCH_SIZE);
            try {
                const vectors = await embedTexts(
                    provider,
                    kb.embeddingModel,
                    batch.map((chunk) => chunk.content),
                    embedDeadline,
                );
                const rows: { id: string; embedding: number[] }[] = [];
                for (let j = 0; j < batch.length; j++) {
                    const vector = vectors[j];
                    if (!vector?.length) {
                        failed += 1;
                        continue;
                    }
                    rows.push({ id: batch[j]!.id, embedding: vector });
                }
                await writeEmbeddings(rows);
                updated += rows.length;
            } catch (error) {
                logger.error('knowledge.reindex_batch_failed', { kbId: kb.id, after: batch[batch.length - 1]?.id, ...errorLogFields(error) });
                failed += batch.length;
                lastError = error instanceof Error ? error.message : String(error);
            }
        }

        if (outOfBudget || page.length < SCAN_PAGE_SIZE) break;
    }

    if (leaseLost) {
        failed += Math.max(0, total - updated - failed);
        lastError = lastError ?? '任务租约已失效，本轮重建中止';
    } else if (outOfBudget) {
        failed += Math.max(0, total - updated - failed);
        lastError = `嵌入总预算（${INDEX_EMBED_BUDGET_MS}ms）用尽，本次只处理完 ${updated} 个分块`;
    }

    return {
        ok: failed === 0,
        providerName: provider.name,
        total,
        updated,
        failed,
        lastError,
    };
}

let handlersRegistered = false;

export function registerKnowledgeJobHandlers(): void {
    if (handlersRegistered) return;
    handlersRegistered = true;

    registerJobHandler(JOB_KB_EMBED_DOCUMENT, async (ctx) => {
        const docId = String(ctx.payload.docId ?? '');
        const kbId = String(ctx.payload.kbId ?? '');
        if (!docId || !kbId) throw new Error('kb:embed-document 缺少 docId/kbId');
        const [doc] = await db.select().from(kbDocuments).where(eq(kbDocuments.id, docId)).limit(1);
        if (!doc) return;
        const [kb] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, kbId)).limit(1);
        if (!kb) return;
        const provider = await resolveKbEmbeddingProvider(kb);
        if (!provider?.apiKey) {
            await db.update(kbDocuments).set({ status: 'ready' }).where(eq(kbDocuments.id, docId));
            return;
        }
        const chunks = await db.select({ id: kbChunks.id, content: kbChunks.content }).from(kbChunks).where(eq(kbChunks.documentId, docId));
        const res = await embedDocumentChunks(docId, kbId, kb.embeddingModel, provider, chunks, ctx);
        return { docId, kbId, ...res };
    });

    registerJobHandler(JOB_KB_REINDEX, async (ctx) => {
        const kbId = String(ctx.payload.kbId ?? '');
        if (!kbId) throw new Error('kb:reindex 缺少 kbId');
        const [kb] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, kbId)).limit(1);
        if (!kb) return;
        const result = await runKbReindex(kb, ctx);
        return {
            ok: result.ok,
            providerName: result.providerName,
            total: result.total,
            updated: result.updated,
            failed: result.failed,
            lastError: result.lastError,
        };
    });
}

/** 请求侧调用：确保处理器已注册后入队，并安排一次进程内异步执行 */
export async function enqueueEmbedDocumentJob(kbId: string, docId: string): Promise<string> {
    registerKnowledgeJobHandlers();
    const job = await enqueueJob({ type: JOB_KB_EMBED_DOCUMENT, payload: { kbId, docId }, maxAttempts: 2 });
    scheduleJobDrain([JOB_KB_EMBED_DOCUMENT]);
    return job.id;
}

export async function enqueueReindexJob(kbId: string): Promise<string> {
    registerKnowledgeJobHandlers();
    const job = await enqueueJob({ type: JOB_KB_REINDEX, payload: { kbId }, maxAttempts: 2 });
    scheduleJobDrain([JOB_KB_REINDEX]);
    return job.id;
}
