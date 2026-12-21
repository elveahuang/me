/**
 * IPv4 / IPv6 字面量底层解析（零依赖叶子模块，供 client-ip 与 outbound 共用）。
 */

/** 解析点分十进制 IPv4，返回 4 个 0-255 字节；非法返回 null */
export function parseIpv4(input: string): number[] | null {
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
export function parseIpv6Groups(input: string): number[] | null {
    let text = input.trim().toLowerCase();
    if (!text) return null;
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
