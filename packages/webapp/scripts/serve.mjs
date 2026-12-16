import { createReadStream, existsSync, statSync } from 'node:fs';
import http from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
    '.map': 'application/json; charset=utf-8',
};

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
    try {
        const host = req.headers.host || 'localhost';
        const url = new URL(req.url || '/', `http://${host}`);

        if (req.method === 'GET' || req.method === 'HEAD') {
            const file = tryStatic(url.pathname);
            if (file) {
                res.statusCode = 200;
                res.setHeader('content-type', MIME[extname(file.filePath)] || 'application/octet-stream');
                res.setHeader('content-length', file.stat.size);
                res.setHeader('x-content-type-options', 'nosniff');
                // 仅带内容哈希的 /assets/* 构建产物用一年不可变缓存；favicon 等根路径文件短缓存，避免发版后长期拿旧文件
                const isHashedAsset = url.pathname.startsWith('/assets/');
                res.setHeader('cache-control', isHashedAsset ? 'public, max-age=31536000, immutable' : 'public, max-age=300');
                if (req.method === 'HEAD') return res.end();
                const stream = createReadStream(file.filePath);
                stream.on('error', () => res.destroy());
                stream.pipe(res);
                return;
            }
        }

        const headers = new Headers();
        for (const [key, value] of Object.entries(req.headers)) {
            if (Array.isArray(value)) for (const v of value) headers.append(key, v);
            else if (value !== undefined) headers.set(key, value);
        }
        // 直连部署（未经反代）时没有 x-forwarded-for：用 socket 地址补齐，供 Better Auth 限流按真实客户端区分桶，
        // 否则生产环境所有请求会共用同一个 per-path 限流桶。已有透传头时保持原样，避免覆盖反代链。
        if (!headers.has('x-forwarded-for') && !headers.has('cf-connecting-ip') && !headers.has('x-real-ip')) {
            const remote = req.socket?.remoteAddress;
            if (remote) headers.set('x-forwarded-for', remote);
        }
        const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
        const request = new Request(url, {
            method: req.method,
            headers,
            body: hasBody ? Readable.toWeb(req) : undefined,
            duplex: hasBody ? 'half' : undefined,
        });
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
        if (!response.body) return res.end();
        const nodeStream = Readable.fromWeb(response.body);
        nodeStream.on('error', () => res.destroy());
        nodeStream.pipe(res);
    } catch (error) {
        console.error('[serve] request failed:', error);
        if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader('content-type', 'text/plain; charset=utf-8');
        }
        res.end('Internal Server Error');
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
