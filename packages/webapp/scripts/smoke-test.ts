import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

// 加载环境变量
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

async function runSmokeTests() {
    console.log('🚀 开始执行全链路系统冒烟测试…\n');
    let passed = 0;
    let failed = 0;

    function assert(condition: boolean, desc: string) {
        if (condition) {
            console.log(`  ✓ [PASS] ${desc}`);
            passed++;
        } else {
            console.error(`  ✗ [FAIL] ${desc}`);
            failed++;
        }
    }

    // 1. 测试 Bigram 相似度与 RAG 兜底算法
    console.log('1. 测试 Bigram 关键词检索算法');
    const { bigrams, bigramScore } = await import('../src/server/utils/embedding');
    const bg1 = bigrams('你好世界');
    assert(bg1.has('你好') && bg1.has('好世') && bg1.has('世界'), '正确提取中文 Bigram 集合');

    const scoreHigh = bigramScore('平台使用指南', '这是ME智能体平台使用指南，包含计费与对话');
    const scoreLow = bigramScore('今天天气怎么样', '这是ME智能体平台使用指南，包含计费与对话');
    assert(scoreHigh > scoreLow && scoreHigh > 0.5, '关键词重叠率精准打分');

    // 2. 测试滑窗限流算法（内存降级与计数逻辑）
    console.log('\n2. 测试滑动窗口限流器');
    const { rateLimit } = await import('../src/server/utils/rate-limit');
    const testId = `smoke_test_${Date.now()}`;
    const r1 = await rateLimit(testId, 3, 60_000);
    assert(r1.ok && r1.retryAfterSec === 0, '首次请求成功放行');
    await rateLimit(testId, 3, 60_000);
    await rateLimit(testId, 3, 60_000);
    const r4 = await rateLimit(testId, 3, 60_000);
    assert(!r4.ok && r4.retryAfterSec > 0, '达到 3 次限额后精准拦截');

    // 3. 测试系统提示词注入器
    console.log('\n3. 测试 System Prompt 变量替换');
    const { buildSystemPrompt } = await import('../src/server/utils/system-prompt');
    const mockAgent = {
        name: '测试智能体',
        systemPrompt: '你好 {{user_name}}，今天是 {{current_date}}。',
    };
    const rendered = buildSystemPrompt(mockAgent, [], '知识库参考资料片段', '工具摘要说明', { name: '测试用户', role: 'admin' });
    assert(rendered.includes('测试用户') && rendered.includes('知识库参考资料片段'), '系统提示词变量注入与 RAG 挂载成功');

    // 4. 测试支付提供商注册表
    console.log('\n4. 测试支付渠道注册表');
    const { getPaymentProvider, listPaymentProviders } = await import('../src/server/utils/payments');
    const mockProvider = getPaymentProvider('mock');
    assert(mockProvider.code === 'mock', 'MockPayProvider 成功加载');
    const providersList = listPaymentProviders();
    assert(
        providersList.some((p) => p.code === 'mock'),
        '可用支付渠道列表正确导出',
    );

    // 5. 测试 Markdown 序列化工具
    console.log('\n5. 测试会话 Markdown 导出序列化');
    // markdown 导出/安全模块已迁至 commons/markdown，与下方契约测试同理用相对路径导入
    const { formatConversationMarkdown } = await import('../../commons/src/markdown/export');
    const sampleMd = formatConversationMarkdown({
        title: '测试对话',
        agentName: '架构助手',
        model: 'deepseek-r1',
        labels: {
            doc: '对话记录',
            untitled: '未命名对话',
            agent: '智能体',
            agentDefault: 'AI 智能体',
            model: '驱动模型',
            modelDefault: '默认模型',
            exportedAt: '导出时间',
            user: '用户',
            reasoning: '深度思考过程',
            attachment: '附件',
            open: '打开',
            toolCall: '工具调用',
        },
        messages: [
            { role: 'user', parts: [{ type: 'text', text: '请介绍一下项目的架构' }] },
            {
                role: 'assistant',
                parts: [
                    { type: 'reasoning', text: '首先分析 TanStack Start 服务端与 Ionic 移动端' },
                    { type: 'text', text: '该项目采用现代化全栈架构。' },
                    {
                        type: 'dynamic-tool',
                        toolCallId: 'tc-1',
                        toolName: 'weather',
                        state: 'output-available',
                        input: { city: '深圳' },
                        output: { city: '深圳', temp: 26 },
                    },
                ],
            },
        ],
    });
    assert(sampleMd.includes('# 对话记录: 测试对话'), '包含标题标头');
    assert(sampleMd.includes('### 👤 用户') && sampleMd.includes('### 🤖 架构助手'), '包含双方身份标头');
    assert(sampleMd.includes('> 💭 **深度思考过程**:') && sampleMd.includes('首先分析 TanStack Start'), '包含深度思考折叠引用');
    assert(sampleMd.includes('> 🛠️ **工具调用** (`weather`):'), '包含工具调用结构化输出');

    // 6. 测试会员额度与余量边界计算
    console.log('\n6. 测试会员配额边界计算');
    function calculateRemaining(quota: number | null, used: number): number | null {
        if (quota === null) return null;
        return Math.max(0, quota - used);
    }
    assert(calculateRemaining(null, 50) === null, '无限次套餐余量为 null (无限制)');
    assert(calculateRemaining(20, 5) === 15, '未耗尽时准确计算剩余额度');
    assert(calculateRemaining(20, 25) === 0, '超出配额时不出现负数，截断为 0');

    // 6.1 测试套餐折扣与续费判定（契约函数，双端共用）
    // 用相对路径导入：本脚本由 tsx 直接执行，@commons 别名只在 Vite 构建期生效
    console.log('\n6.1 测试套餐折扣与续费判定');
    const { bestYearlyDiscountPercent, isActivePaidPlan, yearlyDiscountPercent } = await import('../../commons/src/contract/index');
    const monthlyPlan = {
        id: 'p1',
        code: 'pro',
        name: 'Pro',
        description: '',
        chatQuotaPerDay: 200,
        monthlyPriceCents: 2900,
        yearlyPriceCents: null,
        enabled: true,
        sortOrder: 1,
    };
    const yearlyPlan = { ...monthlyPlan, yearlyPriceCents: 27840 };
    const noDiscountPlan = { ...monthlyPlan, yearlyPriceCents: 34800 };
    assert(yearlyDiscountPercent(monthlyPlan) === null, '无年付价格时不显示折扣角标');
    assert(yearlyDiscountPercent(yearlyPlan) === 20, '年付折扣由真实价格算出（27840/34800 = -20%）');
    assert(yearlyDiscountPercent(noDiscountPlan) === null, '年付不低于月付 ×12 时不显示折扣');
    assert(bestYearlyDiscountPercent([monthlyPlan, yearlyPlan, noDiscountPlan]) === 20, '取套餐中最高的年付折扣');
    assert(bestYearlyDiscountPercent([monthlyPlan, noDiscountPlan]) === null, '全部无折扣时返回 null');
    assert(
        isActivePaidPlan(yearlyPlan, { plan: { ...yearlyPlan, code: 'pro' }, expiresAt: '2027-01-01T00:00:00.000Z' }) === true,
        '到期前的当前付费套餐可续费',
    );
    assert(isActivePaidPlan(yearlyPlan, { plan: yearlyPlan, expiresAt: null }) === false, '免费档不可续费（仅展示态）');
    assert(isActivePaidPlan(yearlyPlan, { plan: { ...yearlyPlan, code: 'max' }, expiresAt: '2027-01-01T00:00:00.000Z' }) === false, '非当前套餐不是续费语义');

    // 7. 测试文档切块分片算法
    console.log('\n7. 测试 RAG 知识库切块算法');
    const { chunkText } = await import('../src/server/utils/embedding');
    const longText = '段落一：企业级多智能体协同平台。\n\n段落二：基于 TanStack Start 与 Ionic 架构。\n\n段落三：离线高可用检索支持。';
    const chunks = chunkText(longText, 30, 5);
    assert(chunks.length >= 2, '按长度与重叠量正确拆分为多个切块');
    assert(
        chunks.every((c) => c.length > 0),
        '切块内容非空且保持文本完整',
    );

    // 8. 测试数据库连接与核心表结构
    console.log('\n8. 测试数据库连通性与核心数据表');
    try {
        const { sql } = await import('drizzle-orm');
        const { db } = await import('../src/server/utils/db');
        const { membershipPlans, agents, user } = await import('../src/server/db/schema');
        await db.execute(sql`SELECT 1`);
        assert(true, 'PostgreSQL 数据库连通正常');

        const [userCount] = await db.select({ count: sql<number>`count(*)` }).from(user);
        const [agentCount] = await db.select({ count: sql<number>`count(*)` }).from(agents);
        const [planCount] = await db.select({ count: sql<number>`count(*)` }).from(membershipPlans);
        assert(Number(userCount?.count ?? 0) >= 0, 'User 表可正常查询');
        assert(Number(agentCount?.count ?? 0) >= 0, 'Agents 表可正常查询');
        assert(Number(planCount?.count ?? 0) >= 0, 'MembershipPlans 表可正常查询');
    } catch (e: unknown) {
        console.warn('  ⚠️ 数据库未运行或无法连接，跳过真实 DB 查询:', (e as Error)?.message);
    }

    // 9. 测试入参与内容归一化纯函数（LIKE 转义、参数夹逼、链接/时间/排序/标签归一）
    console.log('\n9. 测试入参与内容归一化纯函数');
    const { likePattern, intParam } = await import('../src/server/utils/query');
    const { normalizeLink, normalizeSortOrder, parseDateInput, normalizeContentTags } = await import('../src/server/utils/content-ops');

    assert(likePattern('100%') === '%100\\%%', 'LIKE 模式转义 % 通配符');
    assert(likePattern('a_b') === '%a\\_b%', 'LIKE 模式转义 _ 通配符');
    assert(likePattern('  hi  ') === '%hi%' && likePattern('x'.repeat(500)).length === 130, '关键词先 trim 再夹到 128 字符');
    assert(
        intParam('1.7', 10, 1, 100) === 1 && intParam('-3', 10, 1, 100) === 1 && intParam('1e9', 10, 1, 100) === 100 && intParam('abc', 10, 1, 100) === 10,
        '分页参数取整、夹逼、非法值回退',
    );

    const threw400 = (fn: () => unknown): boolean => {
        try {
            fn();
            return false;
        } catch (e: unknown) {
            return (e as { statusCode?: number })?.statusCode === 400;
        }
    };
    assert(
        normalizeLink('/news/1') === '/news/1' && normalizeLink('https://a.com/x') === 'https://a.com/x' && normalizeLink('') === '',
        '链接归一放行站内路径与 http(s) 绝对地址',
    );
    assert(threw400(() => normalizeLink('//evil.com')) && threw400(() => normalizeLink('javascript:alert(1)')), '链接归一拒绝协议相对与 javascript: 协议');
    assert(
        normalizeSortOrder(3.7) === 4 && normalizeSortOrder('abc', 7) === 7 && normalizeSortOrder(1e18) === 1_000_000_000,
        '排序值取整、非法回退、超界夹到安全区间',
    );
    assert(
        parseDateInput('') === null && parseDateInput('2026-01-02') instanceof Date && threw400(() => parseDateInput('not-a-date')),
        '时间入参空值放行、非法值 400',
    );
    assert(normalizeContentTags([' a ', '', 123]).join(',') === 'a,123', '标签归一去空并字符串化');

    // 10. 测试共享契约的展示层不变量（时区固定、金额、徽章/状态映射、日期边界）
    console.log('\n10. 测试共享契约展示层不变量');
    const { badgeTone, dateInputToBoundary, formatDateTime, formatDate, formatTime, formatYuan, isoToDateInput, orderStatusLabelKey, orderStatusTone } =
        await import('../../commons/src/contract/index');
    const boundaryInstant = '2026-09-24T00:30:00+08:00';
    assert(
        formatTime(boundaryInstant) === '00:30' && formatDate(boundaryInstant).endsWith('24'),
        '展示时区固定 Asia/Shanghai（主机时区为 UTC 时该时刻应显示 16:30/23 日）',
    );
    assert(formatDateTime('garbage') === '-' && formatDateTime(null) === '-', '无效时间值回退 - 而不是 Invalid Date');
    assert(formatYuan(1234) === '12.34' && formatYuan(null) === '0.00', '分转元保留两位、空值视为 0.00');
    assert(
        badgeTone('danger') === 'app-bg-danger-soft app-text-danger' &&
            badgeTone(null) === 'app-bg-surface-3 app-text-muted' &&
            badgeTone('不存在的tone') === 'app-bg-surface-3 app-text-muted',
        '徽章 tone 映射且未知值回退 neutral',
    );
    assert(
        orderStatusTone('paid') === 'app-bg-success-soft app-text-success' &&
            orderStatusTone('不存在') === 'app-bg-surface-3 app-text-muted' &&
            orderStatusLabelKey('不存在') === 'billing.statusClosed',
        '订单状态徽章与文案键映射、未知状态回退',
    );
    const endBoundary = dateInputToBoundary('2026-09-24', 'end');
    const startBoundary = dateInputToBoundary('2026-09-24', 'start');
    assert(
        endBoundary !== null &&
            endBoundary.getHours() === 23 &&
            endBoundary.getMinutes() === 59 &&
            endBoundary.getSeconds() === 59 &&
            endBoundary.getMilliseconds() === 999,
        '活动结束边界取当天 23:59:59.999 而不是当天零点',
    );
    assert(
        startBoundary !== null && startBoundary.getHours() === 0 && startBoundary.getMilliseconds() === 0 && dateInputToBoundary('', 'end') === null,
        '起始边界为当天零点、空值不设边界',
    );
    assert(
        isoToDateInput('bad') === '' && isoToDateInput(null) === '' && /^\d{4}-\d{2}-\d{2}$/.test(isoToDateInput('2026-09-24T15:00:00.000Z')),
        'ISO 转日期输入：无效回退空串、有效输出 YYYY-MM-DD',
    );

    // 11. 健康检查 HTTP 状态码与 ready/status 字段契约一致
    console.log('\n11. 测试 /api/health 响应契约');
    const { isHealthStatusConsistent } = await import('../../commons/src/contract/index');
    const { dispatchApiRequest } = await import('../src/server/api-dispatcher');
    const healthRes = await dispatchApiRequest(new Request('http://localhost/api/health'));
    const healthBody = (await healthRes.json()) as {
        status: 'healthy' | 'degraded' | 'unhealthy';
        ready: boolean;
        checks: Record<string, { status: 'up' | 'down' | 'degraded' | 'not_configured' }>;
    };
    assert(
        isHealthStatusConsistent({ status: healthRes.status, body: healthBody }),
        `健康检查 status/ready/HTTP 状态码一致（HTTP ${healthRes.status} / ${healthBody.status}）`,
    );
    assert(healthRes.headers.get('cache-control') === 'no-store', '健康检查响应禁止缓存');
    const { probeHealth } = await import('../src/server/services/public');
    const slowProbe = await probeHealth(new Promise(() => {}), 20);
    const fastProbe = await probeHealth(Promise.resolve(42), 100);
    assert(!slowProbe.ok && fastProbe.ok && fastProbe.value === 42, '健康检查单项探测超时兜底：挂起依赖在超时后判失败，正常探测保留结果');

    // 12. API 文件路由自动发现 + apiHandlers 适配行为
    console.log('\n12. 测试 API 文件路由自动发现与适配行为');
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join, resolve } = await import('node:path');
    const { discoverApiRoutes } = await import('../src/server/api-dispatcher');
    const { apiHandlers } = await import('../src/server/utils/api-route');
    // 脚本由 tsx 从项目根或 webapp 目录执行，按 cwd 定位 src/routes/api 避免依赖 import.meta.url 解析方式
    const apiRoutesDir = resolve(process.cwd(), 'src/routes/api');

    function collectRouteFiles(dir: string, prefix = ''): string[] {
        const out: string[] = [];
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
            if (entry.isDirectory()) out.push(...collectRouteFiles(join(dir, entry.name), rel));
            else if (entry.name.endsWith('.ts')) out.push(rel.replace(/\.ts$/, ''));
        }
        return out;
    }
    const routeFiles = collectRouteFiles(apiRoutesDir).filter((rel) => rel !== 'index' && rel !== '$' && rel !== 'auth' && rel !== 'auth/$');
    const discoveredRoutes = await discoverApiRoutes();
    const discoveredPaths = discoveredRoutes.map((entry) => entry.path);
    const uniqueDiscoveredPaths = new Set(discoveredPaths);
    const fileDerivedPaths = routeFiles.map((rel) => `/api/${rel}`);
    const missingDiscovered = fileDerivedPaths.filter((path) => !uniqueDiscoveredPaths.has(path));
    const extraDiscovered = [...uniqueDiscoveredPaths].filter((path) => !fileDerivedPaths.includes(path));
    assert(
        missingDiscovered.length === 0 && extraDiscovered.length === 0,
        `自动发现的路由与 src/routes/api 文件一一对应（缺失: ${missingDiscovered.join(', ') || '无'}；多余: ${extraDiscovered.join(', ') || '无'}）`,
    );
    assert(discoveredPaths.length === uniqueDiscoveredPaths.size, '自动发现的路由不存在重复路径');

    const staleRouteBindings: string[] = [];
    for (const rel of routeFiles) {
        const text = readFileSync(join(apiRoutesDir, `${rel}.ts`), 'utf8');
        if (text.includes('routeHandlers(') || text.includes('ApiRouteMap')) {
            staleRouteBindings.push(rel);
        }
        if (!/handlers:\s*apiHandlers\(/.test(text)) {
            staleRouteBindings.push(`${rel}（缺少 apiHandlers 声明）`);
        }
    }
    assert(staleRouteBindings.length === 0, `API 路由文件统一使用文件路由 + apiHandlers（异常: ${staleRouteBindings.join(', ') || '无'}）`);

    assert(
        discoveredRoutes.every(({ handlers }) => Boolean(handlers.GET || handlers.POST || handlers.PATCH || handlers.DELETE || handlers.ANY)),
        '自动发现的每个路由文件都声明了至少一个 HTTP 方法处理器',
    );

    const adapted = apiHandlers({
        GET: () => Promise.resolve(new Response('ok', { status: 200 })),
    });
    const adaptedGet = await adapted.GET!({ request: new Request('http://localhost/api/any') });
    const adaptedOptions = await adapted.OPTIONS!({ request: new Request('http://localhost/api/any', { method: 'OPTIONS' }) });
    const adaptedUnknown = await adapted.ANY!({ request: new Request('http://localhost/api/any', { method: 'PATCH' }) });
    assert(adaptedGet.status === 200, 'apiHandlers 正确包装已声明方法处理器');
    assert(adaptedOptions.status === 204, 'apiHandlers 对 OPTIONS 返回 204 预检');
    assert(adaptedUnknown.status === 404, 'apiHandlers 对未声明方法返回统一 404');

    // 13. 安全与输入解析边界（Origin 校验、文档解析、模板注入、向量字面量）
    console.log('\n13. 测试安全与输入解析边界');
    const { isAuthOriginAllowed, isAllowedOrigin } = await import('../src/server/utils/cors');
    assert(isAuthOriginAllowed(new Request('http://localhost/api/auth/sign-in/email', { method: 'POST' })), '无 Origin 的移动端/非浏览器认证请求放行');
    assert(
        isAuthOriginAllowed(new Request('http://localhost/api/auth/sign-in/email', { method: 'POST', headers: { origin: 'http://localhost:5173' } })) &&
            isAllowedOrigin('http://localhost:3000'),
        '白名单内 Origin 的认证请求放行',
    );
    assert(
        !isAuthOriginAllowed(new Request('http://localhost/api/auth/sign-in/email', { method: 'POST', headers: { origin: 'https://evil.example.com' } })),
        '非白名单 Origin 的认证写请求被拒绝',
    );

    const blockedAuthRes = await dispatchApiRequest(
        new Request('http://localhost/api/auth/sign-in/email', {
            method: 'POST',
            headers: { origin: 'https://evil.example.com', 'content-type': 'application/json' },
            body: JSON.stringify({ email: 'a@b.c', password: 'whatever' }),
        }),
    );
    assert(blockedAuthRes.status === 403, '进程内分发器同样拦截非白名单 Origin 的认证写请求');

    const okAuthRes = await dispatchApiRequest(
        new Request('http://localhost/api/auth/sign-in/email', {
            method: 'POST',
            headers: { origin: 'http://localhost:5173', 'content-type': 'application/json' },
            body: JSON.stringify({ email: 'a@b.c', password: 'whatever' }),
        }),
    );
    assert(okAuthRes.status !== 403, '白名单 Origin 的认证写请求不被 Origin 校验拦截');

    const { extractDocumentText } = await import('../src/server/utils/document-parser');
    const htmlParsed = extractDocumentText(Buffer.from('<p>A&#99999999;B&#x110000;C</p>', 'utf8'), { filename: 'x.html', mimeType: 'text/html' });
    assert(htmlParsed.text === 'ABC', 'HTML 越界/代理区数字实体被安全丢弃而不抛 RangeError');
    let binaryRejected = false;
    try {
        extractDocumentText(Buffer.from([0x41, 0x00, 0x42]), { filename: 'bin.txt', mimeType: 'text/plain' });
    } catch (e: unknown) {
        binaryRejected = (e as { statusCode?: number })?.statusCode === 400;
    }
    assert(binaryRejected, '含 NUL 字节的伪文本文件被 400 拒绝');
    let badPdfRejected = false;
    try {
        extractDocumentText(Buffer.from('not a pdf', 'latin1'), { filename: 'bad.pdf', mimeType: 'application/pdf' });
    } catch (e: unknown) {
        badPdfRejected = (e as { statusCode?: number })?.statusCode === 400;
    }
    assert(badPdfRejected, '非法 PDF 文件头被 400 拒绝');

    const { fillTemplate } = await import('../src/server/utils/tools');
    const filledJson = fillTemplate('{"q":"{{q}}","n":{{n}}}', { q: 'a", "injected": true, "z": "', n: 3 });
    const parsedJson = JSON.parse(filledJson) as { q: string; n: number; injected?: boolean };
    assert(
        parsedJson.q === 'a", "injected": true, "z": "' && parsedJson.n === 3 && parsedJson.injected === undefined,
        'HTTP 工具 JSON 模板替换不会注入额外字段',
    );
    const { fillAndPinOrigin, isPrivateAddress } = await import('../src/server/utils/outbound');
    assert(
        isPrivateAddress('127.0.0.1') &&
            isPrivateAddress('10.1.2.3') &&
            isPrivateAddress('::1') &&
            isPrivateAddress('fe80::1') &&
            isPrivateAddress('fd00::1') &&
            !isPrivateAddress('8.8.8.8') &&
            !isPrivateAddress('2001:4860:4860::8888'),
        'SSRF 私网判断覆盖 IPv4 回环/内网与 IPv6 回环/链路本地/唯一本地及公网反例',
    );
    assert(
        isPrivateAddress('::ffff:127.0.0.1') &&
            isPrivateAddress('::ffff:7f00:1') &&
            isPrivateAddress('0:0:0:0:0:ffff:7f00:1') &&
            isPrivateAddress('64:ff9b::7f00:1') &&
            isPrivateAddress('2002:7f00:1::') &&
            isPrivateAddress('::7f00:1'),
        'SSRF 私网判断识别 IPv4 映射/兼容/NAT64/6to4 的十六进制与二进制 IP 段变体',
    );
    const normalFilled = fillAndPinOrigin('https://api.example.com/{{path}}', { path: 'v1/items' });
    assert(normalFilled === 'https://api.example.com/v1/items', '工具 URL 模板正常路径参数可填充');
    let originChangedRejected = false;
    try {
        fillAndPinOrigin('https://{{host}}/v1/items', { host: 'evil.com' });
    } catch (e: unknown) {
        originChangedRejected = (e as { statusCode?: number })?.statusCode === 400;
    }
    assert(originChangedRejected, '工具 URL 模板参数位于主机段时被拒绝（origin 已锁定）');
    const { toPgVectorLiteral } = await import('../src/server/utils/embedding');
    assert(toPgVectorLiteral([1, NaN, Infinity, -Infinity]) === '[1,0,0,0]', '向量字面量将 NaN/Infinity 归一为 0');

    // 14. 配置归一化、上传校验契约与结构化日志字段
    console.log('\n14. 测试配置归一化、上传校验与日志字段');
    const { buildOriginAllowList } = await import('../src/server/utils/cors');
    const allow = buildOriginAllowList({ CORS_ORIGINS: 'https://app.example.com/, *, https://app.example.com', BETTER_AUTH_URL: 'https://api.example.com/' });
    assert(
        !allow.allowList.includes('*') &&
            allow.wildcardConfigured &&
            allow.allowList.includes('https://app.example.com') &&
            allow.allowList.includes('https://api.example.com') &&
            !allow.allowList.includes('https://app.example.com/'),
        'Origin 白名单剔除通配符、去尾斜杠并去重，且记录 wildcardConfigured 告警标记',
    );

    const { validateAttachmentFile, isAttachmentMimeAllowed } = await import('../../commons/src/contract/index');
    assert(
        validateAttachmentFile({ name: '', size: 1, type: 'text/plain' }, 10) === 'nameRequired' &&
            validateAttachmentFile({ name: 'a.txt', size: 0, type: 'text/plain' }, 10) === 'fileEmpty' &&
            validateAttachmentFile({ name: 'a.txt', size: 10 * 1024 * 1024 + 1, type: 'text/plain' }, 10) === 'fileTooLarge' &&
            validateAttachmentFile({ name: 'a.txt', size: 10 * 1024 * 1024, type: 'text/plain' }, 10) === null,
        '附件本地校验按服务端 maxFileSizeMb 边界判定（空名/空文件/超限）',
    );
    assert(
        isAttachmentMimeAllowed([], 'application/pdf') &&
            isAttachmentMimeAllowed(['*/*'], 'application/pdf') &&
            isAttachmentMimeAllowed(['image/*'], 'IMAGE/PNG') &&
            isAttachmentMimeAllowed([' application/pdf ', 'image/*'], 'application/pdf') &&
            !isAttachmentMimeAllowed(['image/*'], 'application/pdf') &&
            validateAttachmentFile({ name: 'a.pdf', size: 10, type: 'application/pdf' }, 10, ['image/*']) === 'mimeTypeNotAllowed',
        'MIME 白名单匹配支持通配符/大小写/裁剪，并在本地校验返回 mimeTypeNotAllowed',
    );

    const { isMimeAllowed } = await import('../src/server/utils/storage');
    assert(
        isMimeAllowed({ allowedMimeTypes: ['image/*'] }, 'image/webp') &&
            isMimeAllowed({ allowedMimeTypes: [] }, 'text/plain') &&
            isMimeAllowed({ allowedMimeTypes: ['*'] }, 'text/plain') &&
            !isMimeAllowed({ allowedMimeTypes: ['image/*'] }, 'text/plain') &&
            !isMimeAllowed({ allowedMimeTypes: ['application/pdf'] }, 'text/plain'),
        '服务端 isMimeAllowed 与前端契约规则一致',
    );

    const { errorLogFields, logger } = await import('../src/server/utils/logger');
    const errFields = errorLogFields(new Error('boom'));
    assert(
        errFields.errorName === 'Error' && errFields.errorMessage === 'boom' && typeof logger.warn === 'function',
        '结构化日志错误字段可序列化且 logger 导出完整',
    );

    // 15. 迁移快照完整性：journal 每个迁移都要有对应 snapshot，且最新快照链与当前 schema 无差异
    console.log('\n15. 测试数据库迁移快照完整性');
    const { existsSync } = await import('node:fs');
    const migrationDir = resolve(process.cwd(), 'src/server/db/migrations');
    const journal = JSON.parse(readFileSync(resolve(migrationDir, 'meta/_journal.json'), 'utf8')) as {
        entries: { idx: number; tag: string }[];
    };
    const missingSnapshots = journal.entries.filter((entry) => {
        const prefix = entry.tag.split('_')[0];
        return !existsSync(resolve(migrationDir, 'meta', `${prefix}_snapshot.json`));
    });
    assert(missingSnapshots.length === 0, `journal 中每个迁移都有对应 snapshot 文件（缺失: ${missingSnapshots.map((e) => e.tag).join(', ') || '无'}）`);
    const latestEntry = journal.entries[journal.entries.length - 1];
    const latestPrefix = latestEntry ? latestEntry.tag.split('_')[0] : '';
    const latestSnapshotPath = resolve(migrationDir, 'meta', `${latestPrefix}_snapshot.json`);
    if (existsSync(latestSnapshotPath)) {
        const { generateDrizzleJson, generateMigration } = await import('drizzle-kit/api');
        const currentSchema = await import('../src/server/db/schema');
        const prevSnapshot = JSON.parse(readFileSync(latestSnapshotPath, 'utf8')) as { id: string };
        const currentSnapshot = generateDrizzleJson(currentSchema as unknown as Record<string, unknown>, prevSnapshot.id);
        const pendingStatements = await generateMigration(prevSnapshot as never, currentSnapshot as never);
        assert(pendingStatements.length === 0, `最新迁移快照与当前 schema.ts 无待生成变更（实际 ${pendingStatements.length} 条）`);
    }

    // 16. 评审整改回归：Markdown 消毒、客户端 IP 解析、上传报文快路径、上下文预算、环境审计、mock 支付闸门
    console.log('\n16. 测试评审整改变更');

    const { secureMarkdownPlugins, BLOCKED_HTML_TAGS } = await import('../../commons/src/markdown/security');
    const { parseMarkdown } = await import('@comark/vue/parse');
    const securityPlugins = secureMarkdownPlugins();
    assert(
        securityPlugins.length === 1 && securityPlugins[0]?.name === 'security' && BLOCKED_HTML_TAGS.includes('script') && BLOCKED_HTML_TAGS.includes('iframe'),
        'Markdown 安全插件把 security 放在首位并屏蔽 script/iframe 等标签',
    );
    const parsedUnsafe = await parseMarkdown(
        'hello <script>alert(1)</script> <iframe src="x"></iframe> <meta http-equiv="refresh"> <img src="x" onerror="alert(1)"> **bold**',
        {
            plugins: securityPlugins,
        },
    );
    const parsedUnsafeJson = JSON.stringify(parsedUnsafe);
    assert(
        !/"script"|"iframe"/.test(parsedUnsafeJson) &&
            !parsedUnsafeJson.includes('http-equiv') &&
            !parsedUnsafeJson.includes('onerror') &&
            parsedUnsafeJson.includes('"strong"'),
        'Markdown 渲染树移除 script/iframe/meta 标签与 onerror 属性，正常语法保留',
    );

    const savedEnv = {
        trusted: process.env.TRUSTED_PROXIES,
        nodeEnv: process.env.NODE_ENV,
        mock: process.env.MOCK_PAY_ENABLED,
        wxAppId: process.env.WECHAT_PAY_APP_ID,
        wxMchId: process.env.WECHAT_PAY_MCH_ID,
        wxApiKey: process.env.WECHAT_PAY_API_KEY,
        wxPublicKey: process.env.WECHAT_PAY_PUBLIC_KEY,
        wxPrivateKey: process.env.WECHAT_PAY_PRIVATE_KEY,
        wxPrivateKeyPath: process.env.WECHAT_PAY_PRIVATE_KEY_PATH,
    };
    try {
        const { resolveClientIp, normalizeClientIpHeaders, ipMatchesCidr } = await import('../src/server/utils/client-ip');
        delete process.env.TRUSTED_PROXIES;
        const spoofedHeaders = new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8', 'x-real-ip': '9.9.9.9', 'cf-connecting-ip': '8.8.8.8' });
        assert(
            resolveClientIp({ headers: spoofedHeaders, peerAddress: '8.8.8.8' }).ip === '8.8.8.8',
            '未配 TRUSTED_PROXIES 且对端为公网时忽略全部转发头（防伪造）',
        );
        assert(
            resolveClientIp({ headers: spoofedHeaders, peerAddress: '127.0.0.1' }).ip === '9.9.9.9',
            '未配 TRUSTED_PROXIES 且对端为本机代理时取 x-real-ip，不取 XFF 最左值或 cf-connecting-ip',
        );
        process.env.TRUSTED_PROXIES = '10.0.0.0/8,127.0.0.1';
        const trustedHeaders = new Headers({ 'x-forwarded-for': '1.2.3.4, 5.6.7.8, 10.0.0.5' });
        assert(resolveClientIp({ headers: trustedHeaders, peerAddress: '127.0.0.1' }).ip === '5.6.7.8', '配置 TRUSTED_PROXIES 后 XFF 自右向左剥离可信跳');
        assert(resolveClientIp({ headers: trustedHeaders, peerAddress: '8.8.8.8' }).ip === '8.8.8.8', '配置 TRUSTED_PROXIES 后对端不在白名单时忽略转发头');
        assert(
            ipMatchesCidr('10.1.2.3', '10.0.0.0/8') &&
                ipMatchesCidr('::ffff:10.1.2.3', '10.0.0.0/8') &&
                !ipMatchesCidr('11.0.0.1', '10.0.0.0/8') &&
                !ipMatchesCidr('bad', '10.0.0.0/8'),
            'CIDR 匹配支持 IPv4 映射地址且非法输入返回 false',
        );
        const mutableRequest = new Request('http://localhost/api/chat', { headers: { 'x-forwarded-for': '1.2.3.4, 10.0.0.5', 'cf-connecting-ip': '8.8.8.8' } });
        normalizeClientIpHeaders(mutableRequest);
        assert(
            mutableRequest.headers.get('x-forwarded-for') === '10.0.0.5' &&
                mutableRequest.headers.get('x-real-ip') === '10.0.0.5' &&
                !mutableRequest.headers.has('cf-connecting-ip'),
            '入口规范化把转发头改写为单一已校验 IP 并移除 cf-connecting-ip',
        );

        const { parseMultipartBuffer } = await import('../src/server/utils/request-body');
        const mpBody = Buffer.from(
            '--bnd\r\nContent-Disposition: form-data; name="file"; filename="a.txt"\r\nContent-Type: text/plain\r\n\r\nhello\r\n--bnd\r\nContent-Disposition: form-data; name="category"\r\n\r\nchat\r\n--bnd--\r\n',
            'utf8',
        );
        const mpParts = parseMultipartBuffer(mpBody, 'multipart/form-data; boundary=bnd');
        assert(
            mpParts?.length === 2 &&
                mpParts[0]?.name === 'file' &&
                mpParts[0]?.filename === 'a.txt' &&
                mpParts[0]?.type === 'text/plain' &&
                mpParts[0]?.data.toString('utf8') === 'hello' &&
                mpParts[1]?.name === 'category' &&
                mpParts[1]?.data.toString('utf8') === 'chat',
            'multipart 快路径按边界零拷贝切分文件与字段',
        );
        assert(
            parseMultipartBuffer(mpBody, 'application/json') === null &&
                parseMultipartBuffer(Buffer.from('garbage'), 'multipart/form-data; boundary=bnd') === null,
            '非 multipart 或损坏报文返回 null 交给回退解析',
        );

        const { trimWindowToBudget, estimateMessageChars } = await import('../src/server/services/chat');
        const windowMessages = [
            { role: 'user', parts: [{ type: 'text', text: 'a'.repeat(100) }] },
            { role: 'assistant', parts: [{ type: 'text', text: 'b'.repeat(100) }] },
            { role: 'user', parts: [{ type: 'text', text: 'c'.repeat(100) }] },
            { role: 'assistant', parts: [{ type: 'text', text: 'd'.repeat(100) }] },
            { role: 'user', parts: [{ type: 'text', text: 'e'.repeat(50) }] },
        ];
        const trimmed = trimWindowToBudget(windowMessages, 260);
        assert(
            trimmed.length === 3 && trimmed[0]?.role === 'user' && trimmed[trimmed.length - 1]?.parts?.[0]?.text === 'e'.repeat(50),
            '上下文窗口按字符预算保留尾部并从用户消息开始',
        );
        assert(
            estimateMessageChars([
                { type: 'text', text: 'abc' },
                { type: 'dynamic-tool', state: 'output-available', toolCallId: 't1', toolName: 'x', output: 'defg' },
            ]) === 7,
            '消息字符估算计入文本与工具结果',
        );

        const { mergeMcpTools } = await import('../src/server/utils/mcp');
        const fakeTool = (name: string) => ({ name }) as unknown as Parameters<typeof mergeMcpTools>[0][string];
        const merged = mergeMcpTools({ dup: fakeTool('dup'), base: fakeTool('base') }, [
            { serverId: 's', serverName: 's', client: {} as never, tools: { dup: fakeTool('dup'), mcp_x: fakeTool('mcp_x') } },
        ]);
        assert(Object.keys(merged).join(',') === 'dup,base,mcp_x', 'MCP 工具合并时同名工具只保留先出现的内置/HTTP 工具');

        const { buildSystemPrompt } = await import('../src/server/utils/system-prompt');
        const promptText = buildSystemPrompt({ name: '测试', systemPrompt: '你好 {{user_name}}' }, [], '知识片段', null, { name: '恶意\n用户', role: 'admin' });
        assert(
            promptText.includes('恶意 用户') &&
                !promptText.includes('恶意\n用户') &&
                promptText.includes('<<<知识库资料') &&
                promptText.includes('知识库资料结束>>>'),
            '系统提示词清洗昵称换行并用定界符包裹知识库片段',
        );

        const { auditEnv } = await import('../src/server/bootstrap');
        const goodEnv = {
            NODE_ENV: 'production',
            BETTER_AUTH_SECRET: 's'.repeat(40),
            BETTER_AUTH_URL: 'https://me.example.com',
            POSTGRES_URL: 'postgresql://u:p@db:5432/me',
        } as NodeJS.ProcessEnv;
        assert(auditEnv(goodEnv).errors.length === 0, '启动环境审计接受合规的生产配置');
        assert(
            auditEnv({ ...goodEnv, BETTER_AUTH_SECRET: 'x'.repeat(40) }).errors.some((e) => e.includes('占位符') || e.includes('示例')),
            '启动环境审计拒绝占位符密钥',
        );
        assert(
            auditEnv({ ...goodEnv, BETTER_AUTH_URL: '{BETTER_AUTH_URL}' }).errors.length > 0 &&
                auditEnv({ ...goodEnv, POSTGRES_URL: 'not-a-url' }).errors.length > 0 &&
                auditEnv({ ...goodEnv, BETTER_AUTH_SECRET: 'short' }).errors.length > 0,
            '启动环境审计拒绝模板占位 URL、非法连接串与过短密钥',
        );

        const { listPaymentProviders, resolvePaymentProviderCode, canUseMockPay } = await import('../src/server/utils/payments');
        delete process.env.WECHAT_PAY_APP_ID;
        delete process.env.WECHAT_PAY_MCH_ID;
        delete process.env.WECHAT_PAY_API_KEY;
        delete process.env.WECHAT_PAY_PUBLIC_KEY;
        delete process.env.WECHAT_PAY_PRIVATE_KEY;
        delete process.env.WECHAT_PAY_PRIVATE_KEY_PATH;
        process.env.NODE_ENV = 'production';
        delete process.env.MOCK_PAY_ENABLED;
        assert(
            listPaymentProviders().every((p) => p.code !== 'mock') && resolvePaymentProviderCode('auto', 'user') === null && !canUseMockPay('admin'),
            '生产环境未开启 MOCK_PAY_ENABLED 时套餐渠道不暴露 mock 且不可下单',
        );
        process.env.MOCK_PAY_ENABLED = 'true';
        assert(
            canUseMockPay('admin') &&
                !canUseMockPay('user') &&
                resolvePaymentProviderCode('mock', 'admin') === 'mock' &&
                resolvePaymentProviderCode('mock', 'user') === null,
            '生产环境开启 MOCK_PAY_ENABLED 后 mock 仅管理员可用',
        );
        assert(
            listPaymentProviders().every((p) => p.code !== 'mock'),
            '生产环境套餐公开渠道列表即使管理员联调也不暴露 mock',
        );
        process.env.NODE_ENV = 'development';
        process.env.MOCK_PAY_ENABLED = 'false';
        assert(!canUseMockPay('admin') && !canUseMockPay('user'), 'MOCK_PAY_ENABLED=false 时非生产环境也不可用 mock');

        const { buildOriginAllowList } = await import('../src/server/utils/cors');
        const prodAllow = buildOriginAllowList({ CORS_ORIGINS: 'https://app.example.com', BETTER_AUTH_URL: 'https://api.example.com', NODE_ENV: 'production' });
        const devAllow = buildOriginAllowList({ CORS_ORIGINS: '', BETTER_AUTH_URL: 'http://localhost:3000', NODE_ENV: 'development' });
        assert(
            !prodAllow.allowList.some((o) => o.startsWith('http://localhost:')) &&
                prodAllow.allowList.includes('capacitor://localhost') &&
                prodAllow.allowList.includes('https://app.example.com'),
            '生产环境 Origin 白名单剔除 http://localhost:* 本机来源，保留显式来源与原生壳来源',
        );
        assert(
            devAllow.allowList.includes('http://localhost:5173') && devAllow.allowList.includes('http://localhost:3000'),
            '开发环境 Origin 白名单保留本机来源',
        );
    } finally {
        const restore = (key: keyof typeof savedEnv, name: string) => {
            if (savedEnv[key] === undefined) delete process.env[name];
            else process.env[name] = savedEnv[key];
        };
        restore('trusted', 'TRUSTED_PROXIES');
        restore('nodeEnv', 'NODE_ENV');
        restore('mock', 'MOCK_PAY_ENABLED');
        restore('wxAppId', 'WECHAT_PAY_APP_ID');
        restore('wxMchId', 'WECHAT_PAY_MCH_ID');
        restore('wxApiKey', 'WECHAT_PAY_API_KEY');
        restore('wxPublicKey', 'WECHAT_PAY_PUBLIC_KEY');
        restore('wxPrivateKey', 'WECHAT_PAY_PRIVATE_KEY');
        restore('wxPrivateKeyPath', 'WECHAT_PAY_PRIVATE_KEY_PATH');
    }

    const { logger: safeLogger } = await import('../src/server/utils/logger');
    const circularRecord: Record<string, unknown> = { big: 1n };
    circularRecord.self = circularRecord;
    let loggerSafe = true;
    try {
        safeLogger.warn('smoke.logger_safe', circularRecord);
    } catch {
        loggerSafe = false;
    }
    assert(loggerSafe, '结构化日志能安全序列化 BigInt 与循环引用字段而不抛错');

    // 17. 架构评审整改回归：公开桶附件归属、微信公钥模式校验、SSRF 单对象 lookup、工具 headers 脱敏、请求上下文与缓存并发合并
    console.log('\n17. 测试架构评审整改回归');

    const { collectInternalAttachmentIds, dropUnownedAttachmentRefs } = await import('../src/server/services/chat');
    const ownedDocId = '11111111-1111-4111-8111-111111111111';
    const foreignDocId = '22222222-2222-4222-8222-222222222222';
    const mixedParts = [
        {
            type: 'file',
            url: 'https://cdn.example.com/uploads/doc.pdf',
            mediaType: 'application/pdf',
            metadata: { filename: 'doc.pdf', attachmentId: ownedDocId },
        },
        {
            type: 'file',
            url: 'https://cdn.example.com/uploads/other.pdf',
            mediaType: 'application/pdf',
            metadata: { filename: 'other.pdf', attachmentId: foreignDocId },
        },
        {
            type: 'file',
            url: `/api/attachments/${foreignDocId}/raw`,
            mediaType: 'image/png',
            metadata: { filename: 'secret.png', attachmentId: foreignDocId },
        },
    ];
    const collectedIds = collectInternalAttachmentIds(mixedParts);
    assert(collectedIds.includes(ownedDocId) && collectedIds.includes(foreignDocId), '公开桶文档的 metadata.attachmentId 会被收集用于归属与解析');
    const filteredParts = dropUnownedAttachmentRefs(mixedParts, new Set([ownedDocId])) as Array<{ metadata?: { attachmentId?: string } }>;
    assert(
        filteredParts.length === 2 && filteredParts[0]?.metadata?.attachmentId === ownedDocId && filteredParts[1]?.metadata?.attachmentId === undefined,
        '未归属的站内附件被丢弃，外链附带的伪造他人 attachmentId 被剥离',
    );

    const { WechatPayProvider } = await import('../src/server/utils/payments/wechat');
    const savedWxEnv = {
        appId: process.env.WECHAT_PAY_APP_ID,
        mchId: process.env.WECHAT_PAY_MCH_ID,
        apiKey: process.env.WECHAT_PAY_API_KEY,
        privateKey: process.env.WECHAT_PAY_PRIVATE_KEY,
        publicKey: process.env.WECHAT_PAY_PUBLIC_KEY,
        paymentPublicKey: process.env.WECHAT_PAY_PAYMENT_PUBLIC_KEY,
        publicKeyId: process.env.WECHAT_PAY_PUBLIC_KEY_ID,
    };
    try {
        process.env.WECHAT_PAY_APP_ID = 'wx_test_app';
        process.env.WECHAT_PAY_MCH_ID = '1900000001';
        process.env.WECHAT_PAY_API_KEY = '01234567890123456789012345678901';
        process.env.WECHAT_PAY_PRIVATE_KEY = '-----BEGIN PRIVATE KEY-----\ntest\n-----END PRIVATE KEY-----';
        process.env.WECHAT_PAY_PAYMENT_PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\ntest\n-----END PUBLIC KEY-----';
        process.env.WECHAT_PAY_PUBLIC_KEY_ID = 'PUB_KEY_ID_test';
        delete process.env.WECHAT_PAY_PUBLIC_KEY;
        const wxProbe = new WechatPayProvider();
        assert(!wxProbe.isConfigured(), '微信支付公钥模式缺少商户 API 证书时判定未配置而非运行时空指针崩溃');
        process.env.WECHAT_PAY_PUBLIC_KEY = '-----BEGIN PUBLIC KEY-----\nwrong-type\n-----END PUBLIC KEY-----';
        assert(!wxProbe.isConfigured(), 'WECHAT_PAY_PUBLIC_KEY 误填非证书 PEM 时判定未配置');
        process.env.WECHAT_PAY_PUBLIC_KEY = '-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----';
        assert(wxProbe.isConfigured(), '微信支付公钥模式配置齐全（含商户 API 证书）时判定已配置');
    } finally {
        const restoreWx = (key: keyof typeof savedWxEnv, name: string) => {
            if (savedWxEnv[key] === undefined) delete process.env[name];
            else process.env[name] = savedWxEnv[key];
        };
        restoreWx('appId', 'WECHAT_PAY_APP_ID');
        restoreWx('mchId', 'WECHAT_PAY_MCH_ID');
        restoreWx('apiKey', 'WECHAT_PAY_API_KEY');
        restoreWx('privateKey', 'WECHAT_PAY_PRIVATE_KEY');
        restoreWx('publicKey', 'WECHAT_PAY_PUBLIC_KEY');
        restoreWx('paymentPublicKey', 'WECHAT_PAY_PAYMENT_PUBLIC_KEY');
        restoreWx('publicKeyId', 'WECHAT_PAY_PUBLIC_KEY_ID');
    }

    const { guardedLookup } = await import('../src/server/utils/outbound');
    const lookupFn = guardedLookup(false)!;
    const lookupSingleRejected = await new Promise<boolean>((resolveLookup) => {
        lookupFn('localhost', {} as never, (err) => {
            resolveLookup(Boolean(err && (err as { code?: string }).code === 'ECONNREFUSED'));
        });
    });
    const lookupAllRejected = await new Promise<boolean>((resolveLookup) => {
        lookupFn('localhost', { all: true } as never, (err) => {
            resolveLookup(Boolean(err && (err as { code?: string }).code === 'ECONNREFUSED'));
        });
    });
    assert(lookupSingleRejected && lookupAllRejected, 'SSRF guardedLookup 在 all:false 单对象与 all:true 数组形态下均拦截私网解析');

    const { maskToolConfig, mergeToolConfigHeaders } = await import('../src/server/services/admin/tools');
    const maskedTool = maskToolConfig({ url: 'https://api.example.com', headers: { Authorization: 'Bearer secret-token', 'X-Empty': '' } });
    const maskedHeaders = maskedTool.headers as Record<string, string>;
    assert(maskedHeaders.Authorization === '****' && maskedHeaders['X-Empty'] === '', '管理端工具 config.headers 返回前脱敏');
    const mergedTool = mergeToolConfigHeaders(
        { headers: { Authorization: 'Bearer secret-token', 'X-Old': 'remove-me' } },
        { headers: { Authorization: '****', 'X-New': 'v2' } },
    );
    const mergedHeaders = mergedTool.headers as Record<string, string>;
    assert(
        mergedHeaders.Authorization === 'Bearer secret-token' && mergedHeaders['X-New'] === 'v2' && !('X-Old' in mergedHeaders),
        '编辑工具保留掩码原值、写入新值并移除已删除的 header',
    );

    const wechatPostRes = await dispatchApiRequest(new Request('http://localhost/api/auth/wechat', { method: 'POST' }));
    assert(wechatPostRes.status === 404, '已命中具体路由但未声明方法时不回落到 Better Auth 通配');

    const { withRequestId, getCurrentRequestId } = await import('../src/server/request-context');
    const propagatedId = withRequestId('req-trace-test-1', () => getCurrentRequestId());
    assert(propagatedId === 'req-trace-test-1' && getCurrentRequestId() === undefined, 'requestId 通过 AsyncLocalStorage 正确透传且不泄漏');

    const { cacheGetOrSet } = await import('../src/server/utils/redis');
    let fetchCalls = 0;
    const sfKey = `smoke:singleflight:${Date.now()}`;
    const [sf1, sf2, sf3] = await Promise.all([
        cacheGetOrSet(sfKey, 5, async () => {
            fetchCalls += 1;
            await new Promise((r) => setTimeout(r, 30));
            return { value: 42 };
        }),
        cacheGetOrSet(sfKey, 5, async () => {
            fetchCalls += 1;
            return { value: 99 };
        }),
        cacheGetOrSet(sfKey, 5, async () => {
            fetchCalls += 1;
            return { value: 100 };
        }),
    ]);
    assert(fetchCalls === 1 && sf1.value === 42 && sf2.value === 42 && sf3.value === 42, 'cacheGetOrSet 并发缓存未命中时合并为单次回源（singleflight）');

    // 18. 第二轮代码规范与可维护性重构回归校验
    console.log('\n18. 契约工具、上传策略 TTL、封禁判定与动态 CORS 回归校验');
    const { parseChatSegments, extractToolNames, extractPlainText, createUploadConfigLoader, JSON_UI_COMPONENT_NAMES } =
        await import('../../commons/src/contract/index');
    const parsedSegs = parseChatSegments(
        [
            { type: 'reasoning', text: '先查一下天气' },
            { type: 'text', text: '深圳今天 26°C' },
            {
                type: 'file',
                url: '/api/attachments/a1/raw',
                mediaType: 'image/png',
                filename: 'map.png',
                metadata: { filename: 'map.png', attachmentId: 'a1' },
            },
            { type: 'dynamic-tool', toolCallId: 'c1', toolName: 'weather', state: 'output-available' },
            { type: 'tool-search', toolCallId: 'c2', state: 'output-error' },
        ],
        { attachedFileLabel: '附件' },
    );
    assert(
        parsedSegs.length === 3 &&
            parsedSegs[0]?.kind === 'reasoning' &&
            parsedSegs[1]?.kind === 'text' &&
            parsedSegs[2]?.kind === 'file' &&
            parsedSegs[2].isImage &&
            parsedSegs[2].attachmentId === 'a1',
        'parseChatSegments 正确解析思考/正文/附件分片并保留 attachmentId',
    );
    const extractedTools = extractToolNames(
        [
            { type: 'dynamic-tool', toolCallId: 'c1', toolName: 'weather', state: 'output-available' },
            { type: 'dynamic-tool', toolCallId: 'c2', toolName: 'weather', state: 'output-available' },
            { type: 'dynamic-tool', toolCallId: 'c3', toolName: 'search', state: 'output-error' },
        ],
        { fallbackLabel: '工具调用', formatFailed: (n) => `${n}（失败）` },
    );
    assert(extractedTools.length === 2 && extractedTools[0] === 'weather' && extractedTools[1] === 'search（失败）', 'extractToolNames 去重并格式化失败工具');
    assert(
        extractPlainText([
            { type: 'text', text: 'A' },
            { type: 'reasoning', text: 'B' },
            { type: 'text', text: 'C' },
        ]) === 'A\nC',
        'extractPlainText 仅拼接正文文本',
    );
    assert(JSON_UI_COMPONENT_NAMES.join(',') === 'Card,Stat,Badge,Alert', 'JSON_UI_COMPONENT_NAMES 维持四类生成式 UI 组件清单');

    let fakeNow = 1_000_000;
    let cfgCalls = 0;
    let shouldFailCfg = false;
    const loader = createUploadConfigLoader(
        async () => {
            cfgCalls += 1;
            if (shouldFailCfg) throw new Error('network');
            return { maxFileSizeMb: 10 + cfgCalls, relayMaxMb: 10, allowedMimeTypes: ['image/*'] };
        },
        { ttlMs: 5_000, now: () => fakeNow },
    );
    const [c1, c2] = await Promise.all([loader.fetch(), loader.fetch()]);
    assert(cfgCalls === 1 && c1.maxFileSizeMb === 11 && c2.maxFileSizeMb === 11, 'createUploadConfigLoader 并发调用去重');
    fakeNow += 4_000;
    const c3 = await loader.fetch();
    assert(cfgCalls === 1 && c3.maxFileSizeMb === 11, 'createUploadConfigLoader TTL 窗口内复用缓存');
    fakeNow += 2_000;
    shouldFailCfg = true;
    const cFail = await loader.fetch();
    assert(cfgCalls === 2 && cFail.maxFileSizeMb === 20, 'createUploadConfigLoader 过期后请求失败回退默认值且不覆盖缓存');
    shouldFailCfg = false;
    const c4 = await loader.fetch();
    assert(cfgCalls === 3 && c4.maxFileSizeMb === 13, 'createUploadConfigLoader 失败不缓存，下次调用自动重试成功');

    const { isUserActivelyBanned } = await import('../src/server/utils/guard');
    const nowMs = Date.UTC(2026, 5, 1);
    assert(!isUserActivelyBanned(null, nowMs) && !isUserActivelyBanned({ banned: false }, nowMs), '未封禁用户判定放行');
    assert(isUserActivelyBanned({ banned: true, banExpires: null }, nowMs), '永久封禁判定生效');
    assert(isUserActivelyBanned({ banned: true, banExpires: new Date(nowMs + 60_000) }, nowMs), '未过期封禁判定生效');
    assert(!isUserActivelyBanned({ banned: true, banExpires: new Date(nowMs - 1_000) }, nowMs), '已过期封禁判定放行');
    assert(isUserActivelyBanned({ banned: true, banExpires: 'invalid-date' }, nowMs), '非法到期时间按保守策略保持封禁');

    const prevCorsEnv = process.env.CORS_ORIGINS;
    try {
        process.env.CORS_ORIGINS = 'https://dynamic-cors.example.test/';
        assert(isAllowedOrigin('https://dynamic-cors.example.test'), 'cors.ts 随环境变量变更动态刷新白名单');
    } finally {
        if (prevCorsEnv === undefined) delete process.env.CORS_ORIGINS;
        else process.env.CORS_ORIGINS = prevCorsEnv;
    }

    const { parseIpv6Groups } = await import('../src/server/utils/ip-parse');
    const { isUuid } = await import('../src/server/utils/query');
    const { isRejectedByAuth } = await import('../src/lib/http');
    assert(
        parseIpv6Groups('::ffff:127.0.0.1')?.[6] === 0x7f00 && parseIpv6Groups('fe80::1%eth0')?.[0] === 0xfe80,
        '共享 ip-parse 正确解析映射 IPv4 与 zone id',
    );
    assert(isUuid('123e4567-e89b-12d3-a456-426614174000') && !isUuid('not-a-uuid'), '共享 isUuid 正确识别标准 UUID');
    assert(
        isRejectedByAuth({ statusCode: 401 }) && isRejectedByAuth({ response: { status: 403 } }) && !isRejectedByAuth({ status: 500 }),
        'isRejectedByAuth 仅将 401/403 判为鉴权拒绝',
    );

    console.log(`\n========================================`);
    console.log(`🏁 冒烟测试完成: 通过 ${passed} 项，失败 ${failed} 项`);
    console.log(`========================================\n`);

    // 显式退出：Redis / postgres 客户端会保持事件循环，不退出会让 CI 一直挂起
    process.exit(failed > 0 ? 1 : 0);
}

runSmokeTests().catch((err) => {
    console.error('冒烟测试执行失败:', err);
    process.exit(1);
});
