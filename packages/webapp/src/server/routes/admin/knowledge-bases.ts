import { and, asc, count, eq, sql } from 'drizzle-orm';
import type { Provider } from '../../db/schema';
import { kbChunks, kbDocuments, knowledgeBases, providers } from '../../db/schema';
import type { ApiRouteMap } from '../../utils/api-context';
import { assertContentLen } from '../../utils/content-ops';
import { db } from '../../utils/db';
import { extractDocumentText } from '../../utils/document-parser';
import { chunkText, embedTexts, INDEX_EMBED_BUDGET_MS, retrieveContext, toPgVectorLiteral } from '../../utils/embedding';
import { createApiError } from '../../utils/errors';
import { requireAdmin } from '../../utils/guard';
import { assertProviderExists } from '../../utils/providers';
import { intParam } from '../../utils/query';
import { readCappedMultipart, readOptionalJsonBody } from '../../utils/request-body';

const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024;
const MAX_REQUEST_BYTES = 2 * MAX_DOCUMENT_BYTES + 64 * 1024;
const DOCUMENT_TITLE_MAX = 200;
const EMBED_BATCH_SIZE = 16;
const INSERT_BATCH_SIZE = 200;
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

async function embedDocumentChunks(docId: string, kbId: string, model: string, provider: Provider, chunks: { id: string; content: string }[]) {
    const embedDeadline = AbortSignal.timeout(INDEX_EMBED_BUDGET_MS);
    try {
        for (let i = 0; i < chunks.length; i += EMBED_BATCH_SIZE) {
            if (embedDeadline.aborted) {
                console.warn(`[documents] 嵌入总预算（${INDEX_EMBED_BUDGET_MS}ms）用尽（doc=${docId}），offset=${i} 之后分块保持 Bigram 检索可用`);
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
                await writeEmbeddings(
                    batch.map((item, j) => ({
                        id: item.id,
                        embedding: batchVectors[j] ?? [],
                    })),
                );
            } catch (error) {
                console.warn(`[documents] 批次向量生成失败（kb=${kbId}, doc=${docId}, offset=${i}），降级保留 Bigram 索引:`, error);
            }
        }
        await db.update(kbDocuments).set({ status: 'ready' }).where(eq(kbDocuments.id, docId));
    } catch (error) {
        console.error(`[documents] 后台向量索引异常（doc=${docId}）:`, error);
        await db
            .update(kbDocuments)
            .set({ status: 'failed' })
            .where(eq(kbDocuments.id, docId))
            .catch(() => {});
    }
}

export const adminKnowledgeBaseRoutes: ApiRouteMap = {
    'GET /api/admin/knowledge-bases': async (c) => {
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
    },
    'POST /api/admin/knowledge-bases': async (c) => {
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
    },
    'PATCH /api/admin/knowledge-bases/:kbId': async (c) => {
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

        await db.update(knowledgeBases).set(patch).where(eq(knowledgeBases.id, id));
        const [row] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, id));
        if (!row) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });
        return c.json(row);
    },
    'DELETE /api/admin/knowledge-bases/:kbId': async (c) => {
        await requireAdmin(c);
        const id = c.req.param('kbId');
        const deleted = await db.delete(knowledgeBases).where(eq(knowledgeBases.id, id)).returning({ id: knowledgeBases.id });
        if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });
        return c.json({ ok: true });
    },
    'GET /api/admin/knowledge-bases/:kbId/documents': async (c) => {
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
    },
    'POST /api/admin/knowledge-bases/:kbId/documents': async (c) => {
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

        let provider: Provider | undefined;
        if (kb.embeddingProviderId) {
            [provider] = await db.select().from(providers).where(eq(providers.id, kb.embeddingProviderId));
        }
        if (!provider) {
            const rows = await db.select().from(providers).where(eq(providers.enabled, true));
            provider = rows.find((p) => p.isDefault) ?? rows[0];
        }

        const chunkTexts = chunkText(content);
        const chunkEntries = chunkTexts.map((chunkContent) => ({ id: crypto.randomUUID(), content: chunkContent }));
        const providerName = provider?.apiKey ? provider.name : '离线 Bigram 索引';
        const useAsync = Boolean(provider?.apiKey) && chunkEntries.length > EMBED_BATCH_SIZE && c.req.query('sync') !== '1';
        const initialStatus = useAsync ? 'processing' : 'ready';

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

        if (provider?.apiKey) {
            if (useAsync) {
                void embedDocumentChunks(docId, kbId, kb.embeddingModel, provider, chunkEntries);
            } else {
                await embedDocumentChunks(docId, kbId, kb.embeddingModel, provider, chunkEntries);
            }
        }

        const [row] = await db.select().from(kbDocuments).where(eq(kbDocuments.id, docId));
        return c.json({ ...row, format, provider: providerName }, useAsync ? 202 : 200);
    },
    'DELETE /api/admin/knowledge-bases/:kbId/documents/:documentId': async (c) => {
        await requireAdmin(c);
        const kbId = c.req.param('kbId');
        const documentId = c.req.param('documentId');
        const deleted = await db
            .delete(kbDocuments)
            .where(and(eq(kbDocuments.id, documentId), eq(kbDocuments.kbId, kbId)))
            .returning({ id: kbDocuments.id });
        if (!deleted.length) throw createApiError({ statusCode: 404, statusMessage: '文档不存在' });
        return c.json({ ok: true });
    },
    'POST /api/admin/knowledge-bases/:kbId/reindex': async (c) => {
        await requireAdmin(c);
        const kbId = c.req.param('kbId');

        const [kb] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, kbId));
        if (!kb) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });

        let provider: Provider | undefined;
        if (kb.embeddingProviderId) {
            [provider] = await db.select().from(providers).where(eq(providers.id, kb.embeddingProviderId));
        }
        if (!provider) {
            const rows = await db.select().from(providers).where(eq(providers.enabled, true));
            provider = rows.find((p) => p.isDefault) ?? rows[0];
        }
        if (!provider) {
            throw createApiError({ statusCode: 400, statusMessage: '没有可用的嵌入供应商，请先在「模型供应商」中配置' });
        }

        const [totalRow] = await db.select({ n: count() }).from(kbChunks).where(eq(kbChunks.kbId, kbId));
        const total = Number(totalRow?.n ?? 0);

        let updated = 0;
        let failed = 0;
        let lastError: string | null = null;
        const embedDeadline = AbortSignal.timeout(INDEX_EMBED_BUDGET_MS);
        let outOfBudget = false;
        let cursor: { createdAt: string; id: string } | null = null;

        while (!outOfBudget) {
            const conditions = [eq(kbChunks.kbId, kbId)];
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
                            failed++;
                            continue;
                        }
                        rows.push({ id: batch[j]!.id, embedding: vector });
                    }
                    await writeEmbeddings(rows);
                    updated += rows.length;
                } catch (error) {
                    console.error(`[reindex] 批次失败（kb=${kbId} after=${batch[batch.length - 1]?.id}）:`, error);
                    failed += batch.length;
                    lastError = error instanceof Error ? error.message : String(error);
                }
            }

            if (outOfBudget || page.length < SCAN_PAGE_SIZE) break;
        }

        if (outOfBudget) {
            failed += Math.max(0, total - updated - failed);
            lastError = `嵌入总预算（${INDEX_EMBED_BUDGET_MS}ms）用尽，本次只处理完 ${updated} 个分块`;
        }

        return c.json({
            ok: failed === 0,
            knowledgeBase: { id: kb.id, name: kb.name, embeddingModel: kb.embeddingModel, provider: provider.name },
            total,
            updated,
            failed,
            lastError,
        });
    },
    'GET /api/admin/knowledge-bases/:kbId/search': async (c) => {
        await requireAdmin(c);
        const kbId = c.req.param('kbId');
        const q = (c.req.query('q') ?? '').trim();
        if (!q) throw createApiError({ statusCode: 400, statusMessage: '缺少查询参数 q' });

        const [kb] = await db.select().from(knowledgeBases).where(eq(knowledgeBases.id, kbId));
        if (!kb) throw createApiError({ statusCode: 404, statusMessage: '知识库不存在' });

        const { context, hits } = await retrieveContext([kbId], q, 5, 0);
        return c.json({ context, hits });
    },
};
