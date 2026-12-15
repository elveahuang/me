export function parseCookieHeader(header: string | null | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    if (!header) return out;
    for (const part of header.split(';')) {
        const index = part.indexOf('=');
        if (index === -1) continue;
        const key = part.slice(0, index).trim();
        const value = part.slice(index + 1).trim();
        if (!key) continue;
        try {
            out[key] = decodeURIComponent(value);
        } catch {
            out[key] = value;
        }
    }
    return out;
}

export function readCookie(name: string): string | null {
    if (typeof document === 'undefined') return null;
    const parsed = parseCookieHeader(document.cookie);
    return parsed[name] ?? null;
}
