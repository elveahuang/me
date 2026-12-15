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
    const safePath = normalize(pathname).replace(/^([.][.][/\\])+/, '');
    const filePath = resolve(join(clientDir, safePath));
    if (!filePath.startsWith(clientDir)) return null;
    if (!existsSync(filePath)) return null;
    const stat = statSync(filePath);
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
                res.setHeader('cache-control', 'public, max-age=31536000, immutable');
                if (req.method === 'HEAD') return res.end();
                createReadStream(file.filePath).pipe(res);
                return;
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

for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => {
        serverInstance.close(() => process.exit(0));
    });
}
