import crypto from 'node:crypto';
import fs from 'node:fs';

/**
 * 读取非空的环境变量。形如 `{BETTER_AUTH_URL}/api/...` 的模板占位符视为未配置：
 * dotenv 只展开 `${VAR}` 写法，花括号占位符会被原样当成地址使用（回调地址变成非法 URL）。
 */
export function readEnv(name: string): string | undefined {
    const value = process.env[name]?.trim();
    if (!value || isTemplatePlaceholder(value)) return undefined;
    return value;
}

/** 模板占位符：含花括号/尖括号，或整段是 `xxx...` 一类的示例填充 */
export function isTemplatePlaceholder(value: string): boolean {
    return /[{}<>]/.test(value) || /^(x{3,}|\*{3,}|\.{3,})$/i.test(value.trim());
}

/** 文件型凭据的短缓存：isConfigured() 每个请求都会调用，不必每次都读磁盘；轮换证书后最迟 30 秒生效 */
const FILE_CACHE_TTL_MS = 30_000;
const fileCache = new Map<string, { at: number; content: string | null }>();

function readFileCached(path: string): string | null {
    const hit = fileCache.get(path);
    if (hit && Date.now() - hit.at < FILE_CACHE_TTL_MS) return hit.content;
    let content: string | null = null;
    try {
        content = fs.readFileSync(path, 'utf8');
    } catch {
        content = null;
    }
    fileCache.set(path, { at: Date.now(), content });
    return content;
}

/**
 * 读取 PEM 类凭据：优先取变量本身（`\n` 转义还原为真实换行，适配单行环境变量），
 * 其次读 `<name>_PATH` 指向的文件。读不到返回 null。
 */
export function readPemEnv(name: string): string | null {
    const inline = readEnv(name);
    if (inline) return inline.replace(/\\n/g, '\n');
    const path = readEnv(`${name}_PATH`);
    if (!path) return null;
    return readFileCached(path);
}

export function sha256Hex(value: string): string {
    return crypto.createHash('sha256').update(value).digest('hex');
}
