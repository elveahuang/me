import type { ApiContext } from './api-context';
import { getCurrentRequest } from '../request-context';

export const REMOTE_ADDRESS_SYMBOL = Symbol.for('me.remoteAddress');

/** 规范化 IP 字符串（处理代理链首跳、IPv6 映射 IPv4 及端口后缀） */
export function normalizeClientIp(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const first = raw.split(',')[0]?.trim();
    if (!first) return undefined;
    // IPv4:port 形式剥离端口（避免误伤裸 IPv6）
    const noPort = /^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(first) ? first.replace(/:\d+$/, '') : first;
    const stripped = noPort.startsWith('::ffff:') ? noPort.slice(7) : noPort;
    return stripped || undefined;
}

/**
 * 解析真实客户端 IP：
 * 1. 反向代理透传头：`x-forwarded-for`、`x-real-ip`、`cf-connecting-ip`
 * 2. Node `scripts/serve.mjs` 写入的 `req.socket.remoteAddress`（经 Web Request 非枚举 Symbol 透传）
 */
export function getClientIp(input?: ApiContext | Request | Headers): string | undefined {
    let headers: Headers | undefined;
    let request: Request | undefined;

    if (input instanceof Headers) {
        headers = input;
    } else if (input instanceof Request) {
        request = input;
        headers = input.headers;
    } else if (input && 'req' in input && input.req?.raw) {
        request = input.req.raw;
        headers = input.req.raw.headers;
    } else {
        request = getCurrentRequest();
        headers = request?.headers;
    }

    const fromForwarded = normalizeClientIp(headers?.get('x-forwarded-for'));
    if (fromForwarded) return fromForwarded;

    const fromRealIp = normalizeClientIp(headers?.get('x-real-ip'));
    if (fromRealIp) return fromRealIp;

    const fromCf = normalizeClientIp(headers?.get('cf-connecting-ip'));
    if (fromCf) return fromCf;

    const target = request ?? getCurrentRequest();
    if (target) {
        const socketIp = (target as unknown as Record<symbol, unknown>)[REMOTE_ADDRESS_SYMBOL];
        const normalized = normalizeClientIp(socketIp);
        if (normalized) return normalized;
    }

    return undefined;
}
