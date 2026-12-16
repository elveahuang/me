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
    // markdown-export 已迁至 commons，与下方契约测试同理用相对路径导入
    const { formatConversationMarkdown } = await import('../../commons/src/markdown-export');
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
                    { type: 'reasoning', reasoning: '首先分析 Nuxt 4 服务端与 Ionic 移动端' },
                    { type: 'text', text: '该项目采用现代化全栈架构。' },
                    { type: 'tool-weather', toolName: 'weather', output: { city: '深圳', temp: 26 } },
                ],
            },
        ],
    });
    assert(sampleMd.includes('# 对话记录: 测试对话'), '包含标题标头');
    assert(sampleMd.includes('### 👤 用户') && sampleMd.includes('### 🤖 架构助手'), '包含双方身份标头');
    assert(sampleMd.includes('> 💭 **深度思考过程**:') && sampleMd.includes('首先分析 Nuxt 4'), '包含深度思考折叠引用');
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
    // 用相对路径导入：本脚本由 tsx 直接执行，@commons 别名只在 Nuxt 构建期生效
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
    const longText = '段落一：企业级多智能体协同平台。\n\n段落二：基于 Nuxt 4 与 Ionic 架构。\n\n段落三：离线高可用检索支持。';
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
        badgeTone('danger') === 'app-badge-danger' && badgeTone(null) === 'app-badge-neutral' && badgeTone('不存在的tone') === 'app-badge-neutral',
        '徽章 tone 映射且未知值回退 neutral',
    );
    assert(
        orderStatusTone('paid').startsWith('app-badge-') &&
            orderStatusTone('不存在') === 'app-badge-neutral' &&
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
    const { probeHealth } = await import('../src/server/routes/public');
    const slowProbe = await probeHealth(new Promise(() => {}), 20);
    const fastProbe = await probeHealth(Promise.resolve(42), 100);
    assert(!slowProbe.ok && fastProbe.ok && fastProbe.value === 42, '健康检查单项探测超时兜底：挂起依赖在超时后判失败，正常探测保留结果');

    // 12. 单接口 Server Route 与领域路由表一致性 + routeHandlers 适配行为
    console.log('\n12. 测试单接口路由表一致性与适配行为');
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join, resolve } = await import('node:path');
    const { apiRouteMap } = await import('../src/server/api-registry');
    const { apiHandlers, routeHandlers } = await import('../src/server/utils/api-route');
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
    const routeFiles = collectRouteFiles(apiRoutesDir);
    const handlerPatterns = new Set<string>();
    for (const key of Object.keys(apiRouteMap)) {
        const sep = key.indexOf(' ');
        if (sep <= 0) continue;
        handlerPatterns.add(key.slice(sep + 1).replace(/:([A-Za-z0-9_]+)/g, '$$$1'));
    }
    const missingRouteFiles = [...handlerPatterns].filter((pattern) => !routeFiles.includes(pattern.replace(/^\/?api\//, '')));
    assert(missingRouteFiles.length === 0, `每个领域路由键都有对应单接口 route 文件（缺失: ${missingRouteFiles.join(', ') || '无'}）`);

    const extraRouteFiles: string[] = [];
    for (const rel of routeFiles) {
        if (rel === 'index' || rel === '$' || rel === 'auth' || rel === 'auth/$') continue;
        const text = readFileSync(join(apiRoutesDir, `${rel}.ts`), 'utf8');
        if (!text.includes('routeHandlers(')) continue;
        const matched = /routeHandlers\([^,]+,\s*'([^']+)'\)/.exec(text);
        if (!matched) {
            extraRouteFiles.push(`${rel}（缺少 routeHandlers 路径绑定）`);
            continue;
        }
        const pattern = matched[1]!.replace(/\$([A-Za-z0-9_]+)/g, ':$1');
        const hasHandler = Object.keys(apiRouteMap).some((k) => {
            const sep = k.indexOf(' ');
            return sep > 0 && k.slice(sep + 1) === pattern;
        });
        if (!hasHandler) extraRouteFiles.push(`${rel}（路径无对应领域处理器: ${pattern}）`);
    }
    assert(extraRouteFiles.length === 0, `不存在无主或路径不一致的单接口 route 文件（异常: ${extraRouteFiles.join(', ') || '无'}）`);

    const adapted = apiHandlers({
        GET: () => Promise.resolve(new Response('ok', { status: 200 })),
    });
    const adaptedGet = await adapted.GET!({ request: new Request('http://localhost/api/any') });
    const adaptedOptions = await adapted.OPTIONS!({ request: new Request('http://localhost/api/any', { method: 'OPTIONS' }) });
    const adaptedUnknown = await adapted.ANY!({ request: new Request('http://localhost/api/any', { method: 'PATCH' }) });
    assert(adaptedGet.status === 200, 'apiHandlers 正确包装已声明方法处理器');
    assert(adaptedOptions.status === 204, 'apiHandlers 对 OPTIONS 返回 204 预检');
    assert(adaptedUnknown.status === 404, 'apiHandlers 对未声明方法返回统一 404');

    const specific = routeHandlers(
        {
            'GET /api/x/:id': () => Promise.resolve(new Response('a', { status: 200 })),
            'POST /api/x/:id': () => Promise.resolve(new Response('b', { status: 200 })),
        },
        '/api/x/$id',
    );
    const routeGet = await specific.GET!({ request: new Request('http://localhost/api/x/1') });
    const routePost = await specific.POST!({ request: new Request('http://localhost/api/x/1', { method: 'POST' }) });
    assert(routeGet.status === 200 && routePost.status === 200, 'routeHandlers 按路径绑定领域方法并保留对应处理器');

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
