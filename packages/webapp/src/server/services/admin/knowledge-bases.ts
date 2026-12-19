import { and, asc, eq, sql } from 'drizzle-orm';
import { kbChunks, kbDocuments, knowledgeBases, providers } from '../../db/schema';
import type { ApiContext } from '../../utils/api-context';
import { assertContentLen } from '../../utils/content-ops';
import { db } from '../../utils/db';
import { extractDocumentText } from '../../utils/document-parser';
import { chunkText, retrieveContext } from '../../utils/embedding';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { getJob } from '../../utils/jobs';
import {
    EMBED_BATCH_SIZE,
    enqueueEmbedDocumentJob,
    enqueueReindexJob,
    registerKnowledgeJobHandlers,
    resolveKbEmbeddingProvider,
    runKbReindex,
} from '../../utils/knowledge-jobs';
import { assertProviderExists } from '../../utils/providers';
import { intParam } from '../../utils/query';
import { readCappedMultipart, readOptionalJsonBody } from '../../utils/request-body';

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const MAX_REQUEST_BYTES = 2 * MAX_DOCUMENT_BYTES + 64 * 1024;
const DOCUMENT_TITLE_MAX = 200;
const INSERT_BATCH_SIZE = 200;

// 模块加载即注册后台任务处理器，确保 HTTP 入队后的进程内 drain 与启动恢复都能找到处理器
registerKnowledgeJobHandlers();

export async function handleGetAdminKnowledgeBases(c: ApiContext) {
    await requireAdmin(c);
    const [rows, docCounts, chunkCounts, providerRows] = await Promise.all([
        db.select().from(knowledgeBases).orderBy(asc(knowledgeBases.createdAt)),
        db
            .select({ kbId: kbDocuments.kbId, count: sql<number>`count(*)::int` })
            .from(kbDocuments)
            .groupBy(kbDocuments.kbId),
        db
            .select({ kbId: kbChunks.kbId, count: sql<number>`count(*)::int` })
            .from(kbChunks)
            .groupBy(kbChunks.kbId),
        db.select({ id: providers.id, name: providers.name }).from(providers),
    ]);

    const docMap = new Map(docCounts.map((row) => [row.kbId, row.count]));
    const chunkMap = new Map(chunkCounts.map((row) => [row.kbId, row.count]));
    const providerMap = new Map(providerRows.map((row) => [row.id, row.name]));

    return c.json(
        rows.map((kb) => ({
            ...kb,
            providerName: kb.embeddingProviderId ? providerMap.get(kb.embeddingProviderId) : undefined,
            documentCount: docMap.get(kb.id) ?? 0,
            chunkCount: chunkMap.get(kb.id) ?? 0,
        })),
    );
}

export async function handlePostAdminKnowledgeBases(c: ApiContext) {
    await requireAdmin(c);
    const body = await readOptionalJsonBody(c);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!name) throw createApiError({ statusCode: 400, statusMessage: 'name 必填' });
    if (name.length > 100) throw createApiError({ statusCode: 400, statusMessage: 'name 过长（最多 100 字符）' });

    const embeddingProviderId = await assertProviderExists(body.embeddingProviderId, '向量模型供应商');
    const id = crypto.randomUUID();
    await db.insert(knowledgeBases).values({
        id,
        name,
        description: typeof body.description === 'string' ? body.description.slice(0, 500) : '',
        embeddingProviderId,
        embeddingModel:
            typeof body.embeddingModel === 'string' && body.embeddingModel.trim() ? body.embeddingModel.trim().slice(0, 100) : 'text-embedding-3-small',
    });
    const [row] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, id));
    return c.json(row);
}

export async function handlePatchAdminKnowledgeBasesKbId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('kbId');
    const body = await readOptionalJsonBody(c);

    const patch: Record<string, unknown> = { updatedAt: new Date() };
    if (body.name !== undefined) {
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (!name) throw createApiError({ statusCode: 400, statusMessage: '名称不能为空' });
        if (name.length > 100) throw createApiError({ statusCode: 400, statusMessage: 'name 过长（最多 100 字符）' });
        patch.name = name;
    }
    if (body.description !== undefined) patch.description = typeof body.description === 'string' ? body.description.slice(0, 500) : '';
    if (body.embeddingModel !== undefined) {
        const model = typeof body.embeddingModel === 'string' ? body.embeddingModel.trim() : '';
        if (!model) throw createApiError({ statusCode: 400, statusMessage: 'embeddingModel 不能为空' });
        patch.embeddingModel = model.slice(0, 100);
    }
    if (body.embeddingProviderId !== undefined) patch.embeddingProviderId = await assertProviderExists(body.embeddingProviderId, '向量模型供应商');

    const [before] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, id));
    if (!before) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });
    await db.update(knowledgeBases).set(patch).where(eq(knowledgeBases.id, id));
    const [row] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, id));

    // 向量模型或供应商变了，已有向量与新模型的维度/语义空间不再匹配：自动排队重建索引，
    // 否则库里会长期混着两套向量，检索结果看似正常实际按维度被部分索引排除
    let reindexJobId: string | null = null;
    if (row && (row.embeddingModel !== before.embeddingModel || row.embeddingProviderId !== before.embeddingProviderId)) {
        const [chunkRow] = await db
            .select({ n: sql<number>`count(*)::int` })
            .from(kbChunks)
            .where(eq(kbChunks.kbId, id));
        const provider = await resolveKbEmbeddingProvider(row);
        if (Number(chunkRow?.n ?? 0) > 0 && provider?.apiKey) {
            reindexJobId = await enqueueReindexJob(id);
        }
    }
    return c.json({ ...row, reindexJobId });
}

export async function handleDeleteAdminKnowledgeBasesKbId(c: ApiContext) {
    await requireAdmin(c);
    const id = c.req.param('kbId');
    const deleted = await db.delete(knowledgeBases).where(eq(knowledgeBases.id, id)).returning({ id: knowledgeBases.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });
    return c.json({ ok: true });
}

export async function handleGetAdminKnowledgeBasesKbIdDocuments(c: ApiContext) {
    await requireAdmin(c);
    const kbId = c.req.param('kbId');
    const [kb] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, kbId));
    if (!kb) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });

    const limit = intParam(c.req.query('limit'), 200, 1, 500);
    const rows = await db
        .select({
            id: kbDocuments.id,
            kbId: kbDocuments.kbId,
            title: kbDocuments.title,
            chunkCount: kbDocuments.chunkCount,
            status: kbDocuments.status,
            createdAt: kbDocuments.createdAt,
        })
        .from(kbDocuments)
        .where(eq(kbDocuments.kbId, kbId))
        .orderBy(asc(kbDocuments.createdAt))
        .limit(limit);
    return c.json(rows);
}

export async function handlePostAdminKnowledgeBasesKbIdDocuments(c: ApiContext) {
    await requireAdmin(c, { bodyLimitBytes: MAX_REQUEST_BYTES });
    const kbId = c.req.param('kbId');

    const [kb] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, kbId));
    if (!kb) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });

    let title = '未命名文档';
    let content = '';
    let format = 'text';

    const contentType = c.req.header('content-type') ?? '';
    if (contentType.includes('multipart/form-data')) {
        const parts = await readCappedMultipart(c, MAX_REQUEST_BYTES);
        const filePart = parts.find((p) => p.name === 'file');
        const titlePart = parts.find((p) => p.name === 'title');
        if (!filePart) throw createApiError({ statusCode: 400, statusMessage: '缺少 file 字段' });
        const parsed = extractDocumentText(filePart.data, { filename: filePart.filename, mimeType: filePart.type });
        content = parsed.text;
        format = parsed.format;
        title = titlePart?.data.toString('utf-8').trim() || filePart.filename || '未命名文档';
    } else {
        const body = await readOptionalJsonBody<{ title?: unknown; content?: unknown }>(c, MAX_REQUEST_BYTES);
        title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : '未命名文档';
        content = typeof body.content === 'string' ? body.content : '';
    }

    title = assertContentLen(title.trim(), DOCUMENT_TITLE_MAX, '文档标题');
    if (Buffer.byteLength(content, 'utf-8') > MAX_DOCUMENT_BYTES) {
        throw createApiError({ statusCode: 400, statusMessage: '文档内容超过 2MB 限制' });
    }
    if (!content.trim()) {
        throw createApiError({ statusCode: 400, statusMessage: '文档内容为空' });
    }

    const provider = await resolveKbEmbeddingProvider(kb);
    const chunkTexts = chunkText(content);
    const chunkEntries = chunkTexts.map((chunkContent) => ({ id: crypto.randomUUID(), content: chunkContent }));
    const providerName = provider?.apiKey ? provider.name : '离线 Bigram 索引';
    const useAsync = Boolean(provider?.apiKey) && chunkEntries.length > EMBED_BATCH_SIZE && c.req.query('sync') !== '1';
    // 需要向量化的文档先落 processing，嵌入完成（或失败）后才进入终态；离线 Bigram 索引无需嵌入，直接 ready
    const initialStatus = provider?.apiKey ? 'processing' : 'ready';

    const docId = crypto.randomUUID();
    await db.transaction(async (tx) => {
        await tx.insert(kbDocuments).values({
            id: docId,
            kbId,
            title,
            content,
            chunkCount: chunkEntries.length,
            status: initialStatus,
        });
        for (let i = 0; i < chunkEntries.length; i += INSERT_BATCH_SIZE) {
            const batch = chunkEntries.slice(i, i + INSERT_BATCH_SIZE);
            await tx.insert(kbChunks).values(
                batch.map((entry) => ({
                    id: entry.id,
                    kbId,
                    documentId: docId,
                    content: entry.content,
                    embedding: null,
                })),
            );
        }
    });

    let jobId: string | null = null;
    if (provider?.apiKey) {
        if (useAsync) {
            // 异步入队：HTTP 只返回任务标识，worker 在无请求上下文的持久任务中执行
            jobId = await enqueueEmbedDocumentJob(kbId, docId);
        } else {
            // 小文档同步嵌入（仍走同一条嵌入实现，不额外开请求上下文）
            const { embedDocumentChunks } = await import('../../utils/knowledge-jobs');
            const res = await embedDocumentChunks(docId, kbId, kb.embeddingModel, provider, chunkEntries);
            // 同步路径没有重试机会：有分块没拿到向量就直接标 failed（文档与分块已落库，可稍后重建索引）
            if (!res.leaseLost && res.failed > 0) {
                await db.update(kbDocuments).set({ status: 'failed' }).where(eq(kbDocuments.id, docId));
            }
        }
    }

    const [row] = await db.select().from(kbDocuments).where(eq(kbDocuments.id, docId));
    return c.json({ ...row, format, provider: providerName, jobId }, useAsync ? 202 : 200);
}

export async function handleDeleteAdminKnowledgeBasesKbIdDocumentsDocumentId(c: ApiContext) {
    await requireAdmin(c);
    const kbId = c.req.param('kbId');
    const documentId = c.req.param('documentId');
    // kbId 必须进入 WHERE：只在删除后校验返回行的 kbId 会在跨知识库请求时先真实删掉文档再报 404
    const deleted = await db
        .delete(kbDocuments)
        .where(and(eq(kbDocuments.id, documentId), eq(kbDocuments.kbId, kbId)))
        .returning({ id: kbDocuments.id });
    if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '文档不存在' });
    return c.json({ ok: true });
}

export async function handlePostAdminKnowledgeBasesKbIdReindex(c: ApiContext) {
    await requireAdmin(c);
    const kbId = c.req.param('kbId');

    const [kb] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, kbId));
    if (!kb) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });
    const provider = await resolveKbEmbeddingProvider(kb);
    if (!provider) {
        throw createApiError({ statusCode: 400, statusMessage: '没有可用的嵌入供应商，请先在「模型供应商」中配置' });
    }

    // 同步模式（小库/运维手动指定 sync=1）仍等待完成；默认异步入队，避免长任务阻塞 HTTP
    if (c.req.query('sync') === '1') {
        const result = await runKbReindex(kb);
        return c.json({
            ok: result.ok,
            knowledgeBase: { id: kb.id, name: kb.name, embeddingModel: kb.embeddingModel, provider: result.providerName },
            total: result.total,
            updated: result.updated,
            failed: result.failed,
            lastError: result.lastError,
        });
    }

    const jobId = await enqueueReindexJob(kbId);
    const job = await getJob(jobId);
    return c.json(
        {
            ok: true,
            async: true,
            jobId,
            status: job?.status ?? 'pending',
            knowledgeBase: { id: kb.id, name: kb.name, embeddingModel: kb.embeddingModel, provider: provider.name },
            total: 0,
            updated: 0,
            failed: 0,
            lastError: null,
        },
        202,
    );
}

export async function handleGetAdminKnowledgeBasesKbIdReindex(c: ApiContext) {
    await requireAdmin(c);
    const kbId = c.req.param('kbId');
    const jobId = c.req.query('jobId') ?? '';
    if (!jobId) return c.json({ ok: true, status: 'idle', jobId: null });
    const job = await getJob(jobId);
    // 同时按 jobId 与知识库归属校验：避免借其他知识库的 jobId 查询到无关任务状态
    if (!job || job.type !== 'kb:reindex' || String(job.payload?.kbId ?? '') !== kbId) {
        return c.json({ ok: false, status: 'not_found', jobId }, 404);
    }
    const result = (job.result ?? {}) as { ok?: boolean; providerName?: string; total?: number; updated?: number; failed?: number };
    const succeeded = job.status === 'succeeded';
    const resultOk = succeeded && (result.ok ?? true);
    return c.json({
        ok: resultOk,
        status: job.status,
        jobId: job.id,
        attempts: job.attempts,
        lastError: job.lastError,
        knowledgeBase: { provider: result.providerName ?? '' },
        total: result.total ?? 0,
        updated: result.updated ?? 0,
        failed: result.failed ?? 0,
        updatedAt: job.updatedAt.toISOString(),
    });
}

export async function handleGetAdminKnowledgeBasesKbIdSearch(c: ApiContext) {
    await requireAdmin(c);
    const kbId = c.req.param('kbId');
    const q = (c.req.query('q') ?? '').trim();
    if (!q) throw createApiError({ statusCode: 400, statusMessage: '缺少查询参数 q' });

    const [kb] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, kbId));
    if (!kb) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });

    const { context, hits } = await retrieveContext([kbId], q, 5, 0);
    return c.json({ context, hits });
}
