import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { admin, bearer } from 'better-auth/plugins';
import crypto from 'node:crypto';
import { buildOriginAllowList } from './cors';
import { db } from './db';

/**
 * 会话签名密钥：生产环境必须由 BETTER_AUTH_SECRET 提供（bootstrap.ts 的 runEnvGuard 会拒绝启动）；
 * 开发/测试环境缺失时生成进程级随机值，避免使用硬编码默认密钥。构建阶段可能不执行到此处，故保留兜底。
 */
function resolveAuthSecret(): string {
    const fromEnv = process.env.BETTER_AUTH_SECRET?.trim();
    if (fromEnv) return fromEnv;
    if (process.env.NODE_ENV === 'production') {
        throw new Error('BETTER_AUTH_SECRET is required in production');
    }
    return crypto.randomBytes(32).toString('hex');
}

/** 可选反代 IP/CIDR 白名单（逗号分隔，如 `10.0.0.0/8`）；配置后 Better Auth 会按 trustedProxies 从右向左剥离可信跳 */
function trustedProxiesFromEnv(): string[] | undefined {
    const list = (process.env.TRUSTED_PROXIES ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
    return list.length ? list : undefined;
}

export const auth = betterAuth({
    database: drizzleAdapter(db, { provider: 'pg' }),
    secret: resolveAuthSecret(),
    baseURL: process.env.BETTER_AUTH_URL || 'http://localhost:3000',
    trustedOrigins: trustedOrigins(),
    advanced: {
        // better-auth 1.7 对所有 POST 强制 Origin 校验，会拒绝移动端 / 非浏览器客户端
        // （它们不携带 Origin）。显式关闭：
        // - 浏览器端 CSRF 由 SameSite=Lax 的 session cookie 兜底
        // - 跨域访问由 trustedOrigins 与部署层反向代理控制
        disableOriginCheck: true,
        disableCSRFCheck: true,
        ipAddress: {
            // 反代透传头顺序：Cloudflare / Nginx 常见的真实 IP 头优先于 x-forwarded-for
            ipAddressHeaders: ['cf-connecting-ip', 'x-real-ip', 'x-forwarded-for'],
            trustedProxies: trustedProxiesFromEnv(),
        },
    },
    emailAndPassword: {
        enabled: true,
    },
    rateLimit: {
        enabled: true,
        window: 60,
        max: 100,
        // 覆盖内置的 /sign-in/email 3次/10s 严格规则，防暴力尝试同时容纳冒烟测试
        customRules: {
            '/sign-in/email': { window: 60, max: 20 },
            '/sign-up/email': { window: 60, max: 20 },
        },
    },
    plugins: [admin(), bearer()],
});

/**
 * 受信来源：与 CORS 白名单共用 `buildOriginAllowList()`，避免 `CORS_ORIGINS=*` 在
 * Better Auth 侧被原样信任、而在 CORS 侧被忽略造成两套口径。
 */
function trustedOrigins(): string[] {
    return buildOriginAllowList().allowList;
}
