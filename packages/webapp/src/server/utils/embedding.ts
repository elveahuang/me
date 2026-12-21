import { and, eq, inArray, sql } from 'drizzle-orm';
import type { KnowledgeBase, Provider } from '../db/schema';
import { kbChunks, knowledgeBases, providers } from '../db/schema';
import { db } from './db';
import { createApiError as createError } from './errors';
import { errorLogFields, logger } from './logger';
import { readCappedResponseText } from './outbound';

/** RAG：嵌入 + PostgreSQL pgvector 余弦相似度检索（不可比/无向量时平滑回退 Bigram 检索）。 */

const EMBED_ERROR_BODY_MAX_BYTES = 2_000;
const EMBED_BODY_MAX_BYTES = 4_000_000;
const RAG_EMBED_BUDGET_MS = 30_000;
export const INDEX_EMBED_BUDGET_MS = 300_000;
const RAG_EMBED_CONCURRENCY = 4;

/** 仅在退回应用层 Bigram 检索时使用的文本扫描预算 */
const CHUNK_FALLBACK_SCAN_BUDGET = 2000;
const RAG_QUERY_MAX_CHARS = 2000;

export function toPgVectorLiteral(vector: number[]): string {
    return `[${vector.map((n) => (Number.isFinite(n) ? n : 0)).join(',')}]`;
}

export async function embedTexts(provider: Provider, model: string, texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (!provider.apiKey) {
        throw createError({ statusCode: 400, statusMessage: `供应商「${provider.name}」未配置 API Key，无法生成向量` });
    }
    const baseUrl = provider.baseUrl.replace(/\/+$/, '');
    const res = await fetch(`${baseUrl}/embeddings`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${provider.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, input: texts }),
        signal: signal ?? AbortSignal.timeout(30000),
    });
    if (!res.ok) {
        const { text } = await readCappedResponseText(res, EMBED_ERROR_BODY_MAX_BYTES).catch(() => ({ text: '' }));
        throw createError({ statusCode: 502, statusMessage: `Embedding 请求失败（${res.status}）：${text.slice(0, 200)}` });
    }
    const { text, truncated } = await readCappedResponseText(res, EMBED_BODY_MAX_BYTES);
    if (truncated) {
        throw createError({ statusCode: 502, statusMessage: `Embedding 响应超过 ${EMBED_BODY_MAX_BYTES} 字节上限，已放弃本次向量结果` });
    }
    const json = JSON.parse(text) as { data?: { embedding: number[] }[] };
    if (!json.data?.length) {
        throw createError({ statusCode: 502, statusMessage: 'Embedding 响应格式异常' });
    }
    return json.data.map((d) => d.embedding);
}

/** 结构感知文本分块：尊重 Markdown 标题与段落空行，合并至 chunkSize 以内并保留重叠。 */
export function chunkText(content: string, chunkSize = 800, overlap = 100): string[] {
    const normalized = content.replace(/\r\n?/g, '\n').trim();
    if (!normalized) return [''];

    // 在 Markdown 标题行前插入空行断点，使章节标题自然落在分块边界
    const separated = normalized.replace(/(^|\n)(#{1,4}\s+[^\n]+)/g, '$1\n$2');
    const paragraphs = separated
        .split(/\n{2,}/)
        .map((s) => s.trim())
        .filter(Boolean);

    const chunks: string[] = [];
    let current = '';
    for (const para of paragraphs) {
        if ((current + '\n\n' + para).length > chunkSize && current) {
            chunks.push(current);
            current = overlap > 0 ? current.slice(-overlap) + '\n\n' + para : para;
        } else {
            current = current ? current + '\n\n' + para : para;
        }
        while (current.length > chunkSize * 2) {
            chunks.push(current.slice(0, chunkSize));
            current = current.slice(Math.max(1, chunkSize - overlap));
        }
    }
    if (current.trim()) chunks.push(current.trim());
    return chunks.length ? chunks : [normalized.slice(0, chunkSize)];
}

export interface RetrievedChunk {
    score: number;
    content: string;
    documentId: string;
    kbId: string;
}

/** 提取文本的 bigram 集合（用于无向量或维度不一致时的关键词重叠率匹配） */
export function bigrams(text: string): Set<string> {
    const normalized = text.toLowerCase().replace(/[\s\p{P}]+/gu, '');
    const set = new Set<string>();
    for (let i = 0; i < normalized.length - 1; i++) {
        set.add(normalized.slice(i, i + 2));
    }
    if (normalized.length === 1) {
        set.add(normalized);
    }
    return set;
}

/** Bigram 重叠率打分（循环内建议提前算好 query 的 Set） */
export function bigramScore(query: string | ReadonlySet<string>, content: string): number {
    const querySet = typeof query === 'string' ? bigrams(query) : query;
    if (querySet.size === 0) return 0;
    const contentSet = bigrams(content);
    if (contentSet.size === 0) return 0;
    let match = 0;
    for (const b of querySet) {
        if (contentSet.has(b)) match++;
    }
    return match / querySet.size;
}

/**
 * 基于 pgvector 在数据库侧完成单个知识库的余弦相似度检索；
 * 1536 / 1024 维显式命中部分 HNSW 索引，其余维度走精确向量距离排序。
 */
async function queryVectorChunksForKb(
    kbId: string,
    queryVector: number[],
    topK: number,
    minScore: number,
): Promise<{ hits: RetrievedChunk[]; hasComparableVectors: boolean }> {
    const dim = queryVector.length;
    const vecLiteral = toPgVectorLiteral(queryVector);

    const limit = Math.max(1, Math.min(topK, 50));
    let rows: { content: string; documentId: string; kbId: string; score: number }[];

    if (dim === 1536) {
        rows = await db
            .select({
                content: kbChunks.content,
                documentId: kbChunks.documentId,
                kbId: kbChunks.kbId,
                score: sql<number>`(1 - ((${kbChunks.embedding}::vector(1536)) <=> ${vecLiteral}::vector(1536)))::float8`,
            })
            .from(kbChunks)
            .where(
                sql`${kbChunks.kbId} = ${kbId} and ${kbChunks.embedding} is not null and vector_dims(${kbChunks.embedding}) = 1536 and (1 - ((${kbChunks.embedding}::vector(1536)) <=> ${vecLiteral}::vector(1536))) >= ${minScore}`,
            )
            .orderBy(sql`(${kbChunks.embedding}::vector(1536)) <=> ${vecLiteral}::vector(1536) asc`)
            .limit(limit);
    } else if (dim === 1024) {
        rows = await db
            .select({
                content: kbChunks.content,
                documentId: kbChunks.documentId,
                kbId: kbChunks.kbId,
                score: sql<number>`(1 - ((${kbChunks.embedding}::vector(1024)) <=> ${vecLiteral}::vector(1024)))::float8`,
            })
            .from(kbChunks)
            .where(
                sql`${kbChunks.kbId} = ${kbId} and ${kbChunks.embedding} is not null and vector_dims(${kbChunks.embedding}) = 1024 and (1 - ((${kbChunks.embedding}::vector(1024)) <=> ${vecLiteral}::vector(1024))) >= ${minScore}`,
            )
            .orderBy(sql`(${kbChunks.embedding}::vector(1024)) <=> ${vecLiteral}::vector(1024) asc`)
            .limit(limit);
    } else {
        rows = await db
            .select({
                content: kbChunks.content,
                documentId: kbChunks.documentId,
                kbId: kbChunks.kbId,
                score: sql<number>`(1 - (${kbChunks.embedding} <=> ${vecLiteral}::vector))::float8`,
            })
            .from(kbChunks)
            .where(
                sql`${kbChunks.kbId} = ${kbId} and ${kbChunks.embedding} is not null and vector_dims(${kbChunks.embedding}) = ${dim} and (1 - (${kbChunks.embedding} <=> ${vecLiteral}::vector)) >= ${minScore}`,
            )
            .orderBy(sql`${kbChunks.embedding} <=> ${vecLiteral}::vector asc`)
            .limit(limit);
    }

    if (rows.length === 0) {
        // 仅在 0 命中时才用 LIMIT 1 探测是否存在可比较向量，避免每次检索都全量 count(*) 聚合
        const [anyComparable] = await db
            .select({ id: kbChunks.id })
            .from(kbChunks)
            .where(and(eq(kbChunks.kbId, kbId), sql`${kbChunks.embedding} is not null and vector_dims(${kbChunks.embedding}) = ${dim}`))
            .limit(1);
        if (!anyComparable) {
            const [anyMismatched] = await db
                .select({ id: kbChunks.id })
                .from(kbChunks)
                .where(and(eq(kbChunks.kbId, kbId), sql`${kbChunks.embedding} is not null and vector_dims(${kbChunks.embedding}) <> ${dim}`))
                .limit(1);
            if (anyMismatched) {
                logger.warn('rag.embedding_dimension_mismatch', { kbId, queryDim: dim });
            }
            return { hits: [], hasComparableVectors: false };
        }
    }

    return {
        hasComparableVectors: true,
        hits: rows.map((r) => ({
            score: Number.isFinite(r.score) ? r.score : 0,
            content: r.content,
            documentId: r.documentId,
            kbId: r.kbId,
        })),
    };
}

export async function retrieveContext(kbIds: string[], query: string, topK = 5, minScore = 0.3): Promise<{ context: string; hits: RetrievedChunk[] }> {
    const searchQuery = query.trim().slice(0, RAG_QUERY_MAX_CHARS);
    if (!kbIds.length || !searchQuery) return { context: '', hits: [] };

    const kbs = await db.select().from(knowledgeBases).where(inArray(knowledgeBases.id, kbIds));
    if (!kbs.length) return { context: '', hits: [] };

    // 先探测各知识库是否有任何分块（LIMIT 1 走 kb_id 索引），避免对空库发无谓的查询向量请求；
    // 不再用 count(*) groupBy 全量聚合，避免大知识库每次检索都扫描全部 chunk。
    const probeResults = await Promise.all(
        kbs.map(async (kb) => {
            const [row] = await db.select({ id: kbChunks.id }).from(kbChunks).where(eq(kbChunks.kbId, kb.id)).limit(1);
            return row ? kb.id : null;
        }),
    );
    const nonEmptyKbSet = new Set(probeResults.filter((id): id is string => Boolean(id)));
    if (!nonEmptyKbSet.size) return { context: '', hits: [] };

    const providerRows = await db.select().from(providers);
    const byId = new Map(providerRows.map((p) => [p.id, p]));
    const enabledProviders = providerRows.filter((p) => p.enabled);
    const defaultProvider = enabledProviders.find((p) => p.isDefault) ?? enabledProviders[0];

    const vectorHits: RetrievedChunk[] = [];
    const fallbackKbIds: string[] = [];

    const groups: { provider: Provider; model: string; kbIds: string[] }[] = [];
    const groupIndex = new Map<string, number>();
    for (const kb of kbs as KnowledgeBase[]) {
        if (!nonEmptyKbSet.has(kb.id)) continue;
        const configured = kb.embeddingProviderId ? byId.get(kb.embeddingProviderId) : undefined;
        // 停用的供应商不可继续调用，回退默认启用供应商；无启用供应商时降级离线 Bigram
        const provider = (configured?.enabled ? configured : undefined) ?? defaultProvider;
        if (!provider?.apiKey) {
            fallbackKbIds.push(kb.id);
            continue;
        }
        const key = `${provider.id}\u0000${kb.embeddingModel}`;
        const existing = groupIndex.get(key);
        if (existing === undefined) {
            groupIndex.set(key, groups.length);
            groups.push({ provider, model: kb.embeddingModel, kbIds: [kb.id] });
        } else {
            groups[existing]!.kbIds.push(kb.id);
        }
    }

    const deadline = AbortSignal.timeout(RAG_EMBED_BUDGET_MS);
    const queryVectors: (number[] | null)[] = new Array(groups.length).fill(null);
    let cursor = 0;
    const embedWorker = async (): Promise<void> => {
        for (;;) {
            const index = cursor++;
            const group = groups[index];
            if (!group || deadline.aborted) return;
            try {
                const [vector = []] = await embedTexts(group.provider, group.model, [searchQuery], deadline);
                queryVectors[index] = vector;
            } catch (e) {
                logger.warn('rag.query_embedding_failed', {
                    provider: group.provider.name,
                    model: group.model,
                    ...errorLogFields(e),
                });
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(RAG_EMBED_CONCURRENCY, groups.length) }, embedWorker));

    await Promise.all(
        groups.flatMap((group, index) => {
            const queryVector = queryVectors[index];
            if (!queryVector?.length) {
                fallbackKbIds.push(...group.kbIds);
                return [];
            }
            return group.kbIds.map(async (kbId) => {
                const res = await queryVectorChunksForKb(kbId, queryVector, topK, minScore);
                if (!res.hasComparableVectors) {
                    fallbackKbIds.push(kbId);
                    return;
                }
                if (res.hits.length) {
                    vectorHits.push(...res.hits);
                }
            });
        }),
    );

    const fallbackHits: RetrievedChunk[] = [];
    const uniqueFallbackIds = [...new Set(fallbackKbIds)];
    // 多知识库混合挂载（部分有向量、部分无向量或维度未对齐）时，无向量库仍走 Bigram 检索并合并排序，
    // 避免一个向量库命中一条低分结果就导致其余离线知识库整库被跳过。
    if (uniqueFallbackIds.length) {
        const queryBigrams = bigrams(searchQuery);
        if (queryBigrams.size) {
            const perKbLimit = Math.max(1, Math.floor(CHUNK_FALLBACK_SCAN_BUDGET / uniqueFallbackIds.length));
            for (const kbId of uniqueFallbackIds) {
                const rows = await db
                    .select({ content: kbChunks.content, documentId: kbChunks.documentId, kbId: kbChunks.kbId })
                    .from(kbChunks)
                    .where(eq(kbChunks.kbId, kbId))
                    .limit(perKbLimit);
                for (const row of rows) {
                    const score = bigramScore(queryBigrams, row.content);
                    if (score >= 0.08) {
                        fallbackHits.push({ score, content: row.content, documentId: row.documentId, kbId: row.kbId });
                    }
                }
            }
        }
    }

    const hits = [...vectorHits, ...fallbackHits].sort((a, b) => b.score - a.score).slice(0, topK);
    const context = hits.map((h, i) => `[片段 ${i + 1} | 相关度 ${h.score.toFixed(2)}]\n${h.content}`).join('\n\n');
    return { context, hits };
}
