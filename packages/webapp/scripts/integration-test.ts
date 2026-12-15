import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { deflateRawSync, deflateSync } from 'node:zlib';

for (const p of ['.env', '.env.local', '../../.env', '../../.env.local']) {
    const full = resolve(process.cwd(), p);
    if (existsSync(full)) {
        try {
            process.loadEnvFile(full);
        } catch {
            // ignore
        }
    }
}

/** 构造合法单文件 ZIP（用于验证 DOCX 解析器不依赖第三方 ZIP 库即可解压 word/document.xml） */
function buildSingleEntryZip(entryName: string, content: Buffer): Buffer {
    const compressed = deflateRawSync(content);
    const nameBuf = Buffer.from(entryName, 'utf8');

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(0, 42);

    const centralOffset = localHeader.length + nameBuf.length + compressed.length;
    const centralSize = centralHeader.length + nameBuf.length;

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(centralSize, 12);
    eocd.writeUInt32LE(centralOffset, 16);

    return Buffer.concat([localHeader, nameBuf, compressed, centralHeader, nameBuf, eocd]);
}

/** 构造带 FlateDecode 文本流的最小合规 PDF 缓冲区 */
function buildMinimalPdf(lineText: string): Buffer {
    const contentStream = Buffer.from(`BT\n/F1 12 Tf\n72 720 Td\n(${lineText}) Tj\nET`, 'latin1');
    const compressed = deflateSync(contentStream);
    return Buffer.concat([
        Buffer.from('%PDF-1.4\n1 0 obj\n<< /Length ' + compressed.length + ' /Filter /FlateDecode >>\nstream\n', 'latin1'),
        compressed,
        Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
    ]);
}

function deterministicEmbedding(text: string, dims: number): number[] {
    const vec = new Array<number>(dims).fill(0);
    if (text.includes('ALPHA') || text.includes('退款')) {
        vec[0] = 1;
    } else if (text.includes('BETA') || text.includes('容器')) {
        vec[1] = 1;
    } else {
        vec[2] = 1;
    }
    return vec;
}

describe('Enterprise Multi-Agent Integration Suite', async () => {
    const { apiDispatcher: app } = await import('../src/server/api-dispatcher');
    const { closeDbClient, db } = await import('../src/server/utils/db');
    const { closeRedisClient } = await import('../src/server/utils/redis');
    const {
        agents,
        knowledgeBases,
        membershipPlans,
        orders,
        providers,
        session: sessionTable,
        usageCounters,
        user: userTable,
        userMemberships,
    } = await import('../src/server/db/schema');
    const { eq } = await import('drizzle-orm');
    const { getClientIp, REMOTE_ADDRESS_SYMBOL } = await import('../src/server/utils/client-ip');
    const { activateMembership, getMembershipStatus, getTodayUsage, requestOrderRefund } = await import('../src/server/utils/billing');
    const { extractDocumentText } = await import('../src/server/utils/document-parser');
    const { auditEnv, isPlaceholderEnvValue } = await import('../src/server/utils/env-guard');

    const runTag = `itest_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const userId = crypto.randomUUID();
    const otherUserId = crypto.randomUUID();
    const adminId = crypto.randomUUID();
    const planId = crypto.randomUUID();
    const provider1536Id = crypto.randomUUID();
    const provider768Id = crypto.randomUUID();
    const kb1536Id = crypto.randomUUID();
    const kb768Id = crypto.randomUUID();
    const agentId = crypto.randomUUID();
    const otherAgentId = crypto.randomUUID();

    let cookieSecret = (process.env.BETTER_AUTH_SECRET || '').trim();
    if (!cookieSecret) cookieSecret = 'integration-test-fallback-secret-0123456789abcdef';

    const { createHmac } = crypto;
    const signCookie = (token: string) => {
        const sig = createHmac('sha256', cookieSecret).update(token).digest('base64');
        return `better-auth.session_token=${encodeURIComponent(`${token}.${sig}`)}`;
    };

    const userToken = `${runTag}_u_tok`;
    const otherToken = `${runTag}_o_tok`;
    const adminToken = `${runTag}_a_tok`;

    let mockServerPort = 0;
    const mockEmbedServer = http.createServer((req, res) => {
        if (req.url === '/v1536/embeddings' || req.url === '/v768/embeddings') {
            const dims = req.url === '/v1536/embeddings' ? 1536 : 768;
            const chunks: Buffer[] = [];
            req.on('data', (c: Buffer) => chunks.push(c));
            req.on('end', () => {
                const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { input: string[] };
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(
                    JSON.stringify({
                        data: (payload.input ?? []).map((text) => ({
                            embedding: deterministicEmbedding(text, dims),
                        })),
                    }),
                );
            });
            return;
        }
        res.writeHead(404);
        res.end();
    });

    await new Promise<void>((resolveStart) => {
        mockEmbedServer.listen(0, '127.0.0.1', () => {
            const addr = mockEmbedServer.address();
            mockServerPort = typeof addr === 'object' && addr ? addr.port : 0;
            resolveStart();
        });
    });

    // 初始化隔离测试账户、会话、套餐与模型/知识库记录
    const expires = new Date(Date.now() + 3600_000);
    await db.insert(userTable).values([
        { id: userId, name: 'Test User', email: `${runTag}_u@test.local`, emailVerified: true, role: 'user' },
        { id: otherUserId, name: 'Other User', email: `${runTag}_o@test.local`, emailVerified: true, role: 'user' },
        { id: adminId, name: 'Test Admin', email: `${runTag}_a@test.local`, emailVerified: true, role: 'admin' },
    ]);
    await db.insert(sessionTable).values([
        { id: crypto.randomUUID(), userId, token: userToken, expiresAt: expires },
        { id: crypto.randomUUID(), userId: otherUserId, token: otherToken, expiresAt: expires },
        { id: crypto.randomUUID(), userId: adminId, token: adminToken, expiresAt: expires },
    ]);
    await db.insert(membershipPlans).values({
        id: planId,
        code: `${runTag}_pro`,
        name: '集成测试会员',
        description: 'test',
        chatQuotaPerDay: 500,
        monthlyPriceCents: 2900,
        yearlyPriceCents: 29000,
        enabled: true,
        sortOrder: 99,
    });
    await db.insert(providers).values([
        {
            id: provider1536Id,
            name: `${runTag}-1536`,
            baseUrl: `http://127.0.0.1:${mockServerPort}/v1536`,
            apiKey: 'sk-itest-key',
            models: ['deepseek-chat'],
            enabled: true,
            isDefault: false,
        },
        {
            id: provider768Id,
            name: `${runTag}-768`,
            baseUrl: `http://127.0.0.1:${mockServerPort}/v768`,
            apiKey: 'sk-itest-key',
            models: ['deepseek-chat'],
            enabled: true,
            isDefault: false,
        },
    ]);
    await db.insert(knowledgeBases).values([
        { id: kb1536Id, name: `${runTag}-kb-1536`, description: '', embeddingProviderId: provider1536Id, embeddingModel: 'text-embedding-3-small' },
        { id: kb768Id, name: `${runTag}-kb-768`, description: '', embeddingProviderId: provider768Id, embeddingModel: 'nomic-embed-text' },
    ]);
    await db.insert(agents).values([
        {
            id: agentId,
            name: `${runTag}-agent`,
            description: 'test',
            systemPrompt: 'hi',
            model: 'deepseek-chat',
            providerId: provider1536Id,
            enabled: true,
        },
        {
            id: otherAgentId,
            name: `${runTag}-agent-2`,
            description: 'test',
            systemPrompt: 'hi',
            model: 'deepseek-chat',
            providerId: provider1536Id,
            enabled: true,
        },
    ]);

    after(async () => {
        await new Promise<void>((closeDone) => mockEmbedServer.close(() => closeDone()));
        await db.delete(knowledgeBases).where(eq(knowledgeBases.id, kb1536Id));
        await db.delete(knowledgeBases).where(eq(knowledgeBases.id, kb768Id));
        await db.delete(agents).where(eq(agents.id, agentId));
        await db.delete(agents).where(eq(agents.id, otherAgentId));
        await db.delete(providers).where(eq(providers.id, provider1536Id));
        await db.delete(providers).where(eq(providers.id, provider768Id));
        await db.delete(orders).where(eq(orders.userId, userId));
        await db.delete(userMemberships).where(eq(userMemberships.userId, userId));
        await db.delete(membershipPlans).where(eq(membershipPlans.id, planId));
        await db.delete(usageCounters).where(eq(usageCounters.userId, userId));
        await db.delete(userTable).where(eq(userTable.id, userId));
        await db.delete(userTable).where(eq(userTable.id, otherUserId));
        await db.delete(userTable).where(eq(userTable.id, adminId));
        await closeRedisClient();
        await closeDbClient();
    });

    const userCookie = signCookie(userToken);
    const otherCookie = signCookie(otherToken);
    const adminCookie = signCookie(adminToken);

    it('API routing, CORS, auth guards, and unified 404/401/403 JSON responses', async () => {
        const healthRes = await app.fetch(new Request('http://localhost/api/health'));
        assert.equal(healthRes.status, 200);
        assert.equal(healthRes.headers.get('cache-control'), 'no-store');
        const healthBody = (await healthRes.json()) as { checks: { database: { status: string } } };
        assert.equal(healthBody.checks.database.status, 'up');

        // Self-hosted /api/auth/wechat/status takes precedence over /api/auth/* Better Auth catch-all
        const wechatStatusRes = await app.fetch(new Request('http://localhost/api/auth/wechat/status'));
        assert.equal(wechatStatusRes.status, 200);
        const wsJson = (await wechatStatusRes.json()) as Record<string, unknown>;
        assert.equal(typeof wsJson.enabled, 'boolean');

        // Disallowed vs allowed CORS preflight & response headers
        const allowedOpt = await app.fetch(
            new Request('http://localhost/api/health', {
                method: 'OPTIONS',
                headers: { origin: 'http://localhost:5173' },
            }),
        );
        assert.equal(allowedOpt.status, 204);
        assert.equal(allowedOpt.headers.get('access-control-allow-origin'), 'http://localhost:5173');
        assert.equal(allowedOpt.headers.get('access-control-allow-credentials'), 'true');

        const blockedRes = await app.fetch(
            new Request('http://localhost/api/health', {
                headers: { origin: 'https://evil.example.com' },
            }),
        );
        assert.equal(blockedRes.headers.get('access-control-allow-origin'), null);

        // Auth guards
        const anonMe = await app.fetch(new Request('http://localhost/api/me'));
        assert.equal(anonMe.status, 401);
        assert.equal(((await anonMe.json()) as { statusCode: number }).statusCode, 401);

        const nonAdmin = await app.fetch(new Request('http://localhost/api/admin/stats', { headers: { cookie: userCookie } }));
        assert.equal(nonAdmin.status, 403);

        // Unknown path returns JSON 404
        const notFound = await app.fetch(new Request('http://localhost/api/does-not-exist-route', { headers: { cookie: userCookie } }));
        assert.equal(notFound.status, 404);
        const nfBody = (await notFound.json()) as { statusCode: number; statusMessage: string };
        assert.equal(nfBody.statusCode, 404);
        assert.ok(nfBody.statusMessage.includes('/api/does-not-exist-route'));
    });

    it('Client IP extractor supports both proxy headers and socket RemoteAddress symbol', () => {
        const directReq = new Request('http://localhost/api/health');
        Object.defineProperty(directReq, REMOTE_ADDRESS_SYMBOL, { value: '::ffff:203.0.113.42', enumerable: false });
        assert.equal(getClientIp(directReq), '203.0.113.42');

        const proxiedReq = new Request('http://localhost/api/health', {
            headers: { 'x-forwarded-for': '198.51.100.8:443, 10.0.0.2' },
        });
        Object.defineProperty(proxiedReq, REMOTE_ADDRESS_SYMBOL, { value: '127.0.0.1', enumerable: false });
        assert.equal(getClientIp(proxiedReq), '198.51.100.8');
    });

    it('Capped request body rejects oversized payloads (413) & malformed JSON (400)', async () => {
        const badJson = await app.fetch(
            new Request('http://localhost/api/conversations', {
                method: 'POST',
                headers: { cookie: userCookie, 'content-type': 'application/json' },
                body: '{"broken',
            }),
        );
        assert.equal(badJson.status, 400);

        // Exceed 256KB default JSON limit without Content-Length (streaming chunked simulation)
        const hugeText = 'x'.repeat(300 * 1024);
        const hugeStream = new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode(JSON.stringify({ ids: [hugeText] })));
                controller.close();
            },
        });
        const tooBig = await app.fetch(
            new Request('http://localhost/api/notifications/read', {
                method: 'POST',
                headers: { cookie: userCookie, 'content-type': 'application/json' },
                body: hugeStream,
                duplex: 'half',
            } as RequestInit),
        );
        assert.equal(tooBig.status, 413);
    });

    it('Conversations CRUD & pre-quota chat validation prevent false quota deductions', async () => {
        // Create conversation for userId via API
        const createdRes = await app.fetch(
            new Request('http://localhost/api/conversations', {
                method: 'POST',
                headers: { cookie: userCookie, 'content-type': 'application/json' },
                body: JSON.stringify({ agentId, title: '原始标题' }),
            }),
        );
        assert.equal(createdRes.status, 200);
        const conv = (await createdRes.json()) as { id: string; title: string };
        assert.equal(conv.title, '原始标题');

        // Rename & read messages
        const patchRes = await app.fetch(
            new Request(`http://localhost/api/conversations/${conv.id}`, {
                method: 'PATCH',
                headers: { cookie: userCookie, 'content-type': 'application/json' },
                body: JSON.stringify({ title: '新标题' }),
            }),
        );
        assert.equal(patchRes.status, 200);
        assert.equal(((await patchRes.json()) as { title: string }).title, '新标题');

        // Pre-quota checks on /api/chat:
        const beforeUsage = await getTodayUsage(userId);

        // 1) Cross-user conversationId => 403 WITHOUT spending quota
        const crossUserChat = await app.fetch(
            new Request('http://localhost/api/chat', {
                method: 'POST',
                headers: { cookie: otherCookie, 'content-type': 'application/json' },
                body: JSON.stringify({
                    agentId,
                    conversationId: conv.id,
                    messages: [{ role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
                }),
            }),
        );
        assert.equal(crossUserChat.status, 403);
        assert.equal(await getTodayUsage(otherUserId), 0);

        // 2) Agent mismatch on user's own conversationId => 400 WITHOUT spending quota
        const mismatchChat = await app.fetch(
            new Request('http://localhost/api/chat', {
                method: 'POST',
                headers: { cookie: userCookie, 'content-type': 'application/json' },
                body: JSON.stringify({
                    agentId: otherAgentId,
                    conversationId: conv.id,
                    messages: [{ role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
                }),
            }),
        );
        assert.equal(mismatchChat.status, 400);
        assert.equal(await getTodayUsage(userId), beforeUsage);

        // Cleanup conversation via DELETE
        const delRes = await app.fetch(
            new Request(`http://localhost/api/conversations/${conv.id}`, {
                method: 'DELETE',
                headers: { cookie: userCookie },
            }),
        );
        assert.equal(delRes.status, 200);
    });

    it('Billing order concurrency, stacked renewals, and admin refund loop work end-to-end', async () => {
        // Order 1 (monthly)
        const order1Res = await app.fetch(
            new Request('http://localhost/api/billing/orders', {
                method: 'POST',
                headers: { cookie: userCookie, 'content-type': 'application/json' },
                body: JSON.stringify({ planId, period: 'monthly', provider: 'mock' }),
            }),
        );
        assert.equal(order1Res.status, 201);
        const order1 = (await order1Res.json()) as { orderNo: string };
        assert.ok(order1.orderNo.length <= 32);

        // Concurrent activation stays strictly idempotent (single membership row)
        await Promise.all([activateMembership(order1.orderNo, 'mock_tx_1'), activateMembership(order1.orderNo, 'mock_tx_1')]);
        const statusAfterOrder1 = await getMembershipStatus(userId);
        assert.equal(statusAfterOrder1.plan?.code, `${runTag}_pro`);
        assert.equal(statusAfterOrder1.chatQuotaPerDay, 500);
        const exp1 = new Date(statusAfterOrder1.expiresAt!).getTime();

        // Order 2 stacked renewal (monthly)
        const order2Res = await app.fetch(
            new Request('http://localhost/api/billing/orders', {
                method: 'POST',
                headers: { cookie: userCookie, 'content-type': 'application/json' },
                body: JSON.stringify({ planId, period: 'monthly', provider: 'mock' }),
            }),
        );
        assert.equal(order2Res.status, 201);
        const order2 = (await order2Res.json()) as { orderNo: string };
        await activateMembership(order2.orderNo, 'mock_tx_2');

        const statusAfterOrder2 = await getMembershipStatus(userId);
        const exp2 = new Date(statusAfterOrder2.expiresAt!).getTime();
        assert.ok(exp2 > exp1 + 25 * 86_400_000, 'Stacked order 2 extends expiration by ~1 month');

        // Admin refunds Order 1 via HTTP endpoint
        const refund1Res = await app.fetch(
            new Request(`http://localhost/api/admin/orders/${order1.orderNo}/refund`, {
                method: 'POST',
                headers: { cookie: adminCookie, 'content-type': 'application/json' },
                body: JSON.stringify({ reason: '集成测试全额退款' }),
            }),
        );
        assert.equal(refund1Res.status, 200);
        const refund1Body = (await refund1Res.json()) as { status: string; refundNo: string; refundStatus: string };
        assert.equal(refund1Body.status, 'refunded');
        assert.equal(refund1Body.refundStatus, 'SUCCESS');
        assert.ok(refund1Body.refundNo.startsWith('rf_'));

        // Order 2 expiry is rolled back cleanly by ~1 month (back near exp1)
        const statusAfterRefund1 = await getMembershipStatus(userId);
        const expAfterRollback = new Date(statusAfterRefund1.expiresAt!).getTime();
        assert.ok(Math.abs(expAfterRollback - exp1) < 2 * 86_400_000, 'Refunding Order 1 rolls back stacked renewal period');

        // Refund Order 2 as well -> membership fully revoked & downgraded back to free tier
        await requestOrderRefund(order2.orderNo, '退掉续费订单');
        const statusAfterRefund2 = await getMembershipStatus(userId);
        assert.notEqual(statusAfterRefund2.plan?.code, `${runTag}_pro`);
        assert.equal(statusAfterRefund2.expiresAt, null);

        // Idempotent retry on already-refunded order
        const retryRefund = await requestOrderRefund(order1.orderNo, '重复调用');
        assert.equal(retryRefund.status, 'refunded');
    });

    it('Multi-format document parser & live pgvector SQL cosine retrieval (1536d HNSW + 768d)', async () => {
        // Parser format checks
        const docxBuf = buildSingleEntryZip(
            'word/document.xml',
            Buffer.from('<w:document><w:body><w:p><w:r><w:t>ALPHA DOCX 规范内容 &amp; 指南</w:t></w:r></w:p></w:body></w:document>'),
        );
        assert.equal(extractDocumentText(docxBuf, { filename: 'spec.docx' }).text, 'ALPHA DOCX 规范内容 & 指南');

        const pdfBuf = buildMinimalPdf('BETA PDF Vector RAG Guide');
        assert.ok(extractDocumentText(pdfBuf, { filename: 'guide.pdf' }).text.includes('BETA PDF Vector RAG Guide'));

        const csvParsed = extractDocumentText(Buffer.from('name,role\nAlice,Admin'), { filename: 'users.csv' });
        assert.ok(csvParsed.text.includes('name: Alice') && csvParsed.text.includes('role: Admin'));

        const htmlParsed = extractDocumentText(Buffer.from('<script>evil()</script><h1>Title</h1><p>Hello&nbsp;PGVector</p>'), { filename: 'page.html' });
        assert.equal(htmlParsed.text.includes('evil'), false);
        assert.ok(htmlParsed.text.includes('Hello PGVector'));

        assert.throws(() => extractDocumentText(Buffer.from([0x00, 0x01, 0x02, 0x03]), { filename: 'raw.bin' }), {
            statusCode: 400,
        });

        // Upload multi-format DOCX (1536d HNSW KB) & Markdown (768d KB) via admin API & query via pgvector
        const form1536 = new FormData();
        form1536.append(
            'file',
            new File([new Uint8Array(docxBuf)], 'alpha.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
        );
        form1536.append('title', 'Alpha DOCX');
        const up1536 = await app.fetch(
            new Request(`http://localhost/api/admin/knowledge-bases/${kb1536Id}/documents`, {
                method: 'POST',
                headers: { cookie: adminCookie },
                body: form1536,
            }),
        );
        assert.equal(up1536.status, 200);

        const upBeta = await app.fetch(
            new Request(`http://localhost/api/admin/knowledge-bases/${kb1536Id}/documents`, {
                method: 'POST',
                headers: { cookie: adminCookie, 'content-type': 'application/json' },
                body: JSON.stringify({ title: 'Beta Doc', content: 'BETA Kubernetes 容器部署手册' }),
            }),
        );
        assert.equal(upBeta.status, 200);

        // Vector search query targeting ALPHA => must hit Alpha DOCX with cosine similarity ~ 1.0 via HNSW path
        const search1536 = await app.fetch(
            new Request(`http://localhost/api/admin/knowledge-bases/${kb1536Id}/search?q=${encodeURIComponent('ALPHA 文档')}`, {
                headers: { cookie: adminCookie },
            }),
        );
        assert.equal(search1536.status, 200);
        const search1536Body = (await search1536.json()) as { hits: { score: number; content: string }[] };
        assert.ok(search1536Body.hits.length >= 1);
        assert.ok(search1536Body.hits[0]!.content.includes('ALPHA DOCX'));
        assert.ok(search1536Body.hits[0]!.score > 0.99);

        // 768-dim KB retrieval (non-1536 generic pgvector column path)
        const up768 = await app.fetch(
            new Request(`http://localhost/api/admin/knowledge-bases/${kb768Id}/documents`, {
                method: 'POST',
                headers: { cookie: adminCookie, 'content-type': 'application/json' },
                body: JSON.stringify({ title: 'Container Manual', content: '容器编排与节点健康检查 BETA' }),
            }),
        );
        assert.equal(up768.status, 200);

        const search768 = await app.fetch(
            new Request(`http://localhost/api/admin/knowledge-bases/${kb768Id}/search?q=${encodeURIComponent('容器巡检')}`, {
                headers: { cookie: adminCookie },
            }),
        );
        assert.equal(search768.status, 200);
        const search768Body = (await search768.json()) as { hits: { score: number; content: string }[] };
        assert.ok(search768Body.hits[0]!.content.includes('容器编排'));
        assert.ok(search768Body.hits[0]!.score > 0.99);
    });

    it('EnvGuard rejects placeholder admin password and webhook enforces 256KB cap', async () => {
        assert.equal(isPlaceholderEnvValue('admin@123'), true);
        assert.equal(isPlaceholderEnvValue('changeMe123456'), true);
        assert.equal(isPlaceholderEnvValue('Strong!Random99AuthSecret'), false);

        const audited = auditEnv({
            BETTER_AUTH_SECRET: '0123456789abcdef0123456789abcdef',
            BETTER_AUTH_URL: 'https://app.example.com',
            POSTGRES_URL: 'postgres://user:pass@db:5432/app',
            ADMIN_INITIAL_PASSWORD: 'short',
        });
        assert.ok(audited.problems.some((p) => p.includes('ADMIN_INITIAL_PASSWORD')));

        const oversizedWebhook = await app.fetch(
            new Request('http://localhost/api/pay/notify/wechat', {
                method: 'POST',
                headers: { 'content-length': String(300 * 1024), 'content-type': 'application/json' },
                body: '{}',
            }),
        );
        assert.equal(oversizedWebhook.status, 413);
    });
});
