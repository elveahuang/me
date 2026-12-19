import { getCurrentRequest } from '../request-context';
import type { ApiContext } from './api-context';
import { logger } from './logger';
import { isPrivateAddress } from './outbound';

export const REMOTE_ADDRESS_SYMBOL = Symbol.for('me.remoteAddress');

/* ========================================================================== */
/* IP 与 CIDR 解析：统一成 16 字节表示，IPv4 以 IPv4 映射形式参与比较          */
/* ========================================================================== */

type IpBytes = Uint8Array;

function parseIpv4(input: string): number[] | null {
    const parts = input.split('.');
    if (parts.length !== 4) return null;
    const octets: number[] = [];
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const value = Number(part);
        if (value > 255) return null;
        octets.push(value);
    }
    return octets;
}

/** 把 IPv6 文本展开为 8 个 16 位分组；支持 `::` 省略、末尾内嵌点分 IPv4 与 zone id，非法返回 null */
function parseIpv6Groups(input: string): number[] | null {
    let text = input.toLowerCase();
    const zone = text.indexOf('%');
    if (zone !== -1) text = text.slice(0, zone);
    const compressed = text.indexOf('::');
    if (compressed !== -1 && text.indexOf('::', compressed + 1) !== -1) return null;
    const headText = compressed === -1 ? text : text.slice(0, compressed);
    const tailText = compressed === -1 ? '' : text.slice(compressed + 2);
    const parse = (segment: string): number[] | null => {
        if (!segment) return [];
        const groups: number[] = [];
        const parts = segment.split(':');
        for (let i = 0; i < parts.length; i += 1) {
            const part = parts[i]!;
            if (part.includes('.')) {
                // 内嵌 IPv4 只能出现在末尾
                if (i !== parts.length - 1) return null;
                const octets = parseIpv4(part);
                if (!octets) return null;
                groups.push((octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!);
                continue;
            }
            if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
            groups.push(Number.parseInt(part, 16));
        }
        return groups;
    };
    const head = parse(headText);
    const tail = parse(tailText);
    if (!head || !tail) return null;
    if (compressed === -1) return head.length === 8 ? head : null;
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

const V4_MAPPED_PREFIX = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff];

function isV4Mapped(bytes: IpBytes): boolean {
    for (let i = 0; i < 10; i += 1) {
        if (bytes[i] !== 0) return false;
    }
    return bytes[10] === 0xff && bytes[11] === 0xff;
}

function toDotted(bytes: IpBytes): string {
    return `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
}

/** 解析 IP 字面量为 16 字节；非法返回 null */
export function parseIpLiteral(input: string): IpBytes | null {
    const value = input.trim();
    if (!value) return null;
    const octets = parseIpv4(value);
    if (octets) return new Uint8Array([...V4_MAPPED_PREFIX, ...octets]);
    const groups = parseIpv6Groups(value);
    if (!groups) return null;
    const bytes = new Uint8Array(16);
    for (let i = 0; i < 8; i += 1) {
        bytes[i * 2] = groups[i]! >> 8;
        bytes[i * 2 + 1] = groups[i]! & 0xff;
    }
    return bytes;
}

/**
 * 规范化单个 IP 字面量（剥离 IPv4:port 的端口、IPv4 映射的 IPv6 前缀）。
 * 不是合法 IP（或输入是逗号列表）返回 undefined——转发头的列表拆分见 parseForwardedFor。
 */
export function normalizeClientIp(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const value = raw.trim();
    if (!value) return undefined;
    // 仅 IPv4:port 形式剥离端口，避免误伤裸 IPv6
    const candidate = /^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(value) ? value.replace(/:\d+$/, '') : value;
    const bytes = parseIpLiteral(candidate);
    if (!bytes) return undefined;
    return isV4Mapped(bytes) ? toDotted(bytes) : candidate.toLowerCase();
}

/** 拆分 x-forwarded-for，按原顺序保留其中合法的 IP，丢弃伪造的非 IP 片段 */
export function parseForwardedFor(raw: string | null | undefined): string[] {
    if (!raw) return [];
    const result: string[] = [];
    for (const item of raw.split(',')) {
        const ip = normalizeClientIp(item);
        if (ip) result.push(ip);
    }
    return result;
}

interface Cidr {
    bytes: IpBytes;
    bits: number;
}

/** 解析 `IP` 或 `IP/前缀长度`；IPv4 前缀换算到映射形式的 96 + n 位 */
function parseCidr(entry: string): Cidr | null {
    const [address, prefixText, extra] = entry.split('/');
    if (!address || extra !== undefined) return null;
    const bytes = parseIpLiteral(address);
    if (!bytes) return null;
    if (prefixText === undefined) return { bytes, bits: 128 };
    if (!/^\d{1,3}$/.test(prefixText)) return null;
    const prefix = Number(prefixText);
    if (isV4Mapped(bytes)) {
        if (prefix > 128) return null;
        return { bytes, bits: prefix <= 32 ? 96 + prefix : prefix };
    }
    return prefix <= 128 ? { bytes, bits: prefix } : null;
}

/** 前 bits 位逐一比较；配置错误（非法 IP/CIDR）在解析阶段就已返回 null，不会放宽匹配 */
function matchesCidr(ip: IpBytes, range: Cidr): boolean {
    const fullBytes = Math.floor(range.bits / 8);
    for (let i = 0; i < fullBytes; i += 1) {
        if (ip[i] !== range.bytes[i]) return false;
    }
    const remainder = range.bits % 8;
    if (remainder === 0) return true;
    const mask = (0xff << (8 - remainder)) & 0xff;
    return (ip[fullBytes]! & mask) === (range.bytes[fullBytes]! & mask);
}

/** IP 是否落在 CIDR 内；任一侧非法都返回 false */
export function ipMatchesCidr(ip: string, cidr: string): boolean {
    const ipBytes = parseIpLiteral(ip);
    const range = parseCidr(cidr.trim());
    if (!ipBytes || !range) return false;
    return matchesCidr(ipBytes, range);
}

let trustedProxiesCache: { source: string; list: Cidr[] } | null = null;

/** `TRUSTED_PROXIES`（逗号分隔的 IP/CIDR）解析结果，按原始值缓存 */
function getTrustedProxies(): Cidr[] {
    const source = process.env.TRUSTED_PROXIES ?? '';
    if (trustedProxiesCache?.source === source) return trustedProxiesCache.list;
    const list: Cidr[] = [];
    for (const entry of source.split(/[,\s]+/)) {
        if (!entry) continue;
        const parsed = parseCidr(entry);
        if (parsed) list.push(parsed);
        else logger.warn('client_ip.invalid_trusted_proxy', { entry });
    }
    trustedProxiesCache = { source, list };
    return list;
}

/* ========================================================================== */
/* 客户端 IP 解析                                                              */
/* ========================================================================== */

export interface ClientIpResolution {
    /** 解析出的客户端 IP；完全没有可用信息时为 undefined */
    ip?: string;
    /**
     * 直连对端是否为可信代理。未配置 TRUSTED_PROXIES、或对端地址未知（进程内分发的合成请求）时无法判定，
     * 为 null，此时按「单层反代」的宽松规则读取转发头。
     */
    peerTrusted: boolean | null;
    /** 客户端 IP 是否取自转发头（false 表示取自 socket 对端地址） */
    fromForwardedHeader: boolean;
}

/**
 * 未配置白名单时的宽松规则：对端是公网地址说明客户端直连，转发头全部可由客户端伪造，一律不读；
 * 对端是回环/内网地址（本机或容器网络里的反代）或未知时，才按 x-real-ip → x-forwarded-for 最右值取。
 * 最左侧的值由客户端提供，永远不采信；cf-connecting-ip 只有 Cloudflare 直连时才可信，这里不读。
 */
function resolveWithoutTrustList(headers: Headers | undefined, peer: string | undefined): ClientIpResolution {
    if (!headers || (peer && !isPrivateAddress(peer))) {
        return { ip: peer, peerTrusted: null, fromForwardedHeader: false };
    }
    const realIp = normalizeClientIp(headers.get('x-real-ip'));
    if (realIp) return { ip: realIp, peerTrusted: null, fromForwardedHeader: true };
    const forwarded = parseForwardedFor(headers.get('x-forwarded-for'));
    const rightmost = forwarded[forwarded.length - 1];
    if (rightmost) return { ip: rightmost, peerTrusted: null, fromForwardedHeader: true };
    return { ip: peer, peerTrusted: null, fromForwardedHeader: false };
}

/**
 * 统一的客户端 IP 解析，是限流分桶、会话审计与访问日志共用的唯一口径：
 *
 * - 配置了 `TRUSTED_PROXIES` 且对端不在名单内：客户端直连，转发头全部忽略，取对端地址；
 * - 配置了且对端可信：cf-connecting-ip → x-forwarded-for 自右向左剥离可信跳 → x-real-ip → 对端；
 * - 未配置（或对端未知）：见 resolveWithoutTrustList。
 *
 * 「自右向左剥离」成立的前提是代理只在列表尾部追加：最右侧由离本服务最近的代理写入，
 * 越往左越接近客户端、也越可能是客户端自己塞进去的值，遇到第一个非可信地址即停。
 */
export function resolveClientIp(input: { headers?: Headers; peerAddress?: unknown }): ClientIpResolution {
    const peer = normalizeClientIp(input.peerAddress);
    const trusted = getTrustedProxies();
    if (!trusted.length) return resolveWithoutTrustList(input.headers, peer);
    // 对端地址未知：上游入口（server.ts）已把转发头规范化为单一客户端 IP，按宽松规则读取即可
    if (!peer) return resolveWithoutTrustList(input.headers, undefined);

    const isTrusted = (candidate: string): boolean => {
        const bytes = parseIpLiteral(candidate);
        return !!bytes && trusted.some((cidr) => matchesCidr(bytes, cidr));
    };

    if (!isTrusted(peer)) return { ip: peer, peerTrusted: false, fromForwardedHeader: false };

    const headers = input.headers;
    const fromCloudflare = normalizeClientIp(headers?.get('cf-connecting-ip'));
    if (fromCloudflare) return { ip: fromCloudflare, peerTrusted: true, fromForwardedHeader: true };

    const forwarded = parseForwardedFor(headers?.get('x-forwarded-for'));
    if (forwarded.length) {
        let current = peer;
        for (let i = forwarded.length - 1; i >= 0; i -= 1) {
            if (!isTrusted(current)) break;
            current = forwarded[i]!;
        }
        return { ip: current, peerTrusted: true, fromForwardedHeader: true };
    }

    const realIp = normalizeClientIp(headers?.get('x-real-ip'));
    if (realIp) return { ip: realIp, peerTrusted: true, fromForwardedHeader: true };
    return { ip: peer, peerTrusted: true, fromForwardedHeader: false };
}

/**
 * 请求入口统一规范化转发头，之后所有消费方（Better Auth 限流、getClientIp、访问日志）看到同一个客户端 IP：
 * - x-forwarded-for / x-real-ip 改写为解析出的客户端 IP（单值）；
 * - cf-connecting-ip 移除：它只在可信代理之后才有意义，下游不需要再各自判断。
 * 原地修改并返回同一个 Request（Node 的请求头可写）；个别运行时头不可写时保持原样，
 * getClientIp 仍按同一规则解析。
 */
export function normalizeClientIpHeaders(request: Request): Request {
    const peerAddress = (request as unknown as Record<symbol, unknown>)[REMOTE_ADDRESS_SYMBOL];
    const { ip } = resolveClientIp({ headers: request.headers, peerAddress });
    if (!ip) return request;
    const { headers } = request;
    if (headers.get('x-forwarded-for') === ip && headers.get('x-real-ip') === ip && !headers.has('cf-connecting-ip')) return request;
    try {
        headers.set('x-forwarded-for', ip);
        headers.set('x-real-ip', ip);
        headers.delete('cf-connecting-ip');
    } catch {
        // 请求头只读的运行时：不构造新 Request（避免包裹请求体流），交给 getClientIp 兜底
    }
    return request;
}

/**
 * 取当前请求的客户端 IP。入口已规范化转发头；对未经入口的合成请求（冒烟测试、进程内分发）
 * 同样不会采信 x-forwarded-for 最左侧的值。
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

    const target = request ?? getCurrentRequest();
    const peerAddress = target ? (target as unknown as Record<symbol, unknown>)[REMOTE_ADDRESS_SYMBOL] : undefined;
    return resolveClientIp({ headers, peerAddress }).ip;
}
