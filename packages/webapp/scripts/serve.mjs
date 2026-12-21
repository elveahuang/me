import { createReadStream, existsSync, statSync } from 'node:fs';
import http from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

// 以 dist/ 产物启动即视为生产运行。未显式给出 NODE_ENV 时不能落回 undefined：
// mock 支付闸门、Secure cookie、环境审计都按 NODE_ENV === 'production' 判定，缺省会让它们全部按非生产放行。
process.env.NODE_ENV ??= 'production';
// 进程时区固定 UTC（原因见 src/server/utils/process-tz.ts）：必须在服务端入口模块求值之前设置
process.env.TZ = 'UTC';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const projectRoot = resolve(__dirname, '..');
const clientDir = resolve(projectRoot, 'dist/client');
const serverEntry = pathToFileURL(resolve(projectRoot, 'dist/server/server.js')).href;

const { default: server } = await import(serverEntry);
const handler = typeof server === 'function' ? server : server.fetch;

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
};

/**
 * 所有响应统一携带的安全响应头。
 * CSP 只报告不拦截：先在浏览器控制台收集违规、确认业务无依赖（内联主题脚本、S3 直传等）后，
 * 再由反向代理改为强制策略。frame-ancestors 在仅报告模式下不生效，所以另外下发 X-Frame-Options。
 */
const SECURITY_HEADERS = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), geolocation=(), microphone=()',
    'x-frame-options': 'SAMEORIGIN',
    'content-security-policy-report-only': [
        "default-src 'self'",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'self'",
        "form-action 'self'",
        // __root 的内联主题脚本需要在首帧前执行，无法拆成外链
        "script-src 'self' 'unsafe-inline'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob: https:",
        "font-src 'self' data:",
        // 附件走 S3 预签名地址直传（协议与主机由存储配置决定）
        "connect-src 'self' https:",
    ].join('; '),
};

function applySecurityHeaders(req, res) {
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(key, value);
    // TLS 在反向代理终止时，只有代理明确声明本次是 https 才下发 HSTS，直连 http 部署不下发
    const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '')
        .split(',')[0]
        .trim();
    if (forwardedProto === 'https') res.setHeader('strict-transport-security', 'max-age=31536000');
}

function tryStatic(pathname) {
    if (!pathname || pathname === '/') return null;
    let decoded;
    try {
        decoded = decodeURIComponent(pathname);
    } catch {
        return null;
    }
    if (decoded.includes('\0')) return null;
    const safePath = normalize(decoded).replace(/^([.][.][/\\])+/, '');
    const filePath = resolve(join(clientDir, safePath));
    // 用路径分隔符收口前缀，避免 clientDir 为 /app/client 时误放行 /app/client2 下的文件
    const rootPrefix = clientDir.endsWith('\\') || clientDir.endsWith('/') ? clientDir : clientDir + (process.platform === 'win32' ? '\\' : '/');
    if (filePath !== clientDir && !filePath.startsWith(rootPrefix)) return null;
    // 源码映射不对外发布
    if (extname(filePath) === '.map') return null;
    if (!existsSync(filePath)) return null;
    let stat;
    try {
        stat = statSync(filePath);
    } catch {
        return null;
    }
    if (!stat.isFile()) return null;
    return { filePath, stat };
}

const serverInstance = http.createServer(async (req, res) => {
    // 客户端断开（关标签页、切会话、网络中断）时中止请求：SSE 长响应不会因为对端已离开
    // 还继续占着上游模型流、工具连接与数据库连接。响应已完整写出时 close 也会触发，所以先看 writableFinished。
    const controller = new AbortController();
    res.on('close', () => {
        if (!res.writableFinished) controller.abort();
    });

    try {
        const host = req.headers.host || 'localhost';
        let url;
        try {
            url = new URL(req.url || '/', `http://${host}`);
        } catch {
            res.statusCode = 400;
            res.setHeader('content-type', 'text/plain; charset=utf-8');
            applySecurityHeaders(req, res);
            return res.end('Bad Request');
        }

        if (req.method === 'GET' || req.method === 'HEAD') {
            const file = tryStatic(url.pathname);
            if (file) {
                res.statusCode = 200;
                res.setHeader('content-type', MIME[extname(file.filePath)] || 'application/octet-stream');
                res.setHeader('content-length', file.stat.size);
                const isHashedAsset = url.pathname.startsWith('/assets/');
                // 仅带内容哈希的 /assets/* 构建产物用一年不可变缓存；入口 HTML 每次都要重新校验，
                // 否则发版后用户会拿着旧的资源清单去请求已被清理的旧 chunk；其余根路径文件短缓存
                if (extname(file.filePath) === '.html') res.setHeader('cache-control', 'no-cache');
                else res.setHeader('cache-control', isHashedAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
                applySecurityHeaders(req, res);
                if (req.method === 'HEAD') return res.end();
                const stream = createReadStream(file.filePath);
                stream.on('error', () => res.destroy());
                stream.pipe(res);
                return;
            }
            // 构建产物目录下的缺失文件直接 404，不交给 SSR 渲染整页（旧 chunk 在发版后会被请求到）
            if (url.pathname.startsWith('/assets/')) {
                res.statusCode = 404;
                res.setHeader('content-type', 'text/plain; charset=utf-8');
                res.setHeader('cache-control', 'no-store');
                applySecurityHeaders(req, res);
                return res.end('Not Found');
            }
        }

        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
            if (Array.isArray(value)) for (const v of value) headers.append(key, v);
            else if (value !== undefined) headers.set(key, value);
        }
        const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
        const request = new Request(url, {
            method: req.method,
            headers,
            body: hasBody ? Readable.toWeb(req) : undefined,
            duplex: hasBody ? 'half' : undefined,
            signal: controller.signal,
        });
        // socket 对端地址附着在 Request 上，由 server.ts 入口的 normalizeClientIpHeaders 结合 TRUSTED_PROXIES 解析客户端 IP
        Object.defineProperty(request, Symbol.for('me.remoteAddress'), {
            value: req.socket?.remoteAddress ?? '',
            enumerable: false,
        });
        const response = await handler(request);
        res.statusCode = response.status;
        response.headers.forEach((value, key) => {
            if (key.toLowerCase() === 'set-cookie') res.appendHeader(key, value);
            else res.setHeader(key, value);
        });
        applySecurityHeaders(req, res);
        if (!response.body) return res.end();
        // pipeline 在任一侧出错或提前关闭时会销毁两端：上游 Web 流被 cancel，
        // SSE 推送循环才会执行 iterator.return() 释放上游模型流与工具连接
        await pipeline(Readable.fromWeb(response.body), res);
    } catch (error) {
        // 客户端已断开引发的中止不是服务端故障，不记错误日志
        if (controller.signal.aborted) return;
        console.error('[serve] request failed:', error);
        if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('content-type', 'text/plain; charset=utf-8');
            res.end('Internal Server Error');
        } else if (!res.destroyed) {
            res.destroy();
        }
    }
});

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '127.0.0.1';
serverInstance.listen(port, host, () => {
    console.log(`[serve] ME server listening on http://${host}:${port}`);
});

// 注册 HTTP 侧关闭钩子：由 server/bootstrap.ts 的统一关闭流程依次执行
// http server 停止接收新连接 → 排空在途连接 → DB/Redis 资源关闭 → exit(0)
const SHUTDOWN_HOOKS_KEY = Symbol.for('me.shutdownHooks');
const hooks = (globalThis[SHUTDOWN_HOOKS_KEY] ??= new Map());
hooks.set('http:server', {
    phase: 'http',
    fn: () =>
        new Promise((resolveClose) => {
            const forceTimer = setTimeout(() => {
                serverInstance.closeAllConnections?.();
                resolveClose();
            }, 5000);
            forceTimer.unref?.();
            serverInstance.close(() => {
                clearTimeout(forceTimer);
                resolveClose();
            });
            serverInstance.closeIdleConnections?.();
        }),
});
