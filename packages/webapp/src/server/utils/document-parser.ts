import { inflateRawSync, inflateSync } from 'node:zlib';
import { createApiError } from './errors';

export interface ParsedDocument {
    text: string;
    format: 'text' | 'markdown' | 'csv' | 'json' | 'html' | 'docx' | 'pdf';
}

const SUPPORTED_EXTENSIONS = new Set([
    'txt',
    'md',
    'markdown',
    'log',
    'rst',
    'yml',
    'yaml',
    'toml',
    'csv',
    'tsv',
    'json',
    'html',
    'htm',
    'xhtml',
    'docx',
    'pdf',
]);

const ENTITY_MAP: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
};

function decodeCodePoint(code: number): string {
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return '';
    if (code >= 0xd800 && code <= 0xdfff) return '';
    return String.fromCodePoint(code);
}

function decodeEntities(input: string): string {
    return input
        .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => decodeCodePoint(Number.parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_, dec: string) => decodeCodePoint(Number.parseInt(dec, 10)))
        .replace(/&([a-z]+);/gi, (full, name: string) => ENTITY_MAP[name.toLowerCase()] ?? full);
}

function getExtension(filename?: string): string {
    if (!filename) return '';
    const dot = filename.lastIndexOf('.');
    return dot >= 0
        ? filename
              .slice(dot + 1)
              .toLowerCase()
              .trim()
        : '';
}

const MAX_DECOMPRESSED_BYTES = 8 * 1024 * 1024;

function extractZipEntry(zip: Buffer, targetName: string): Buffer | null {
    // 从文件末尾定位 End of Central Directory (0x06054b50)
    const minOffset = Math.max(0, zip.length - 65557);
    let eocdOffset = -1;
    for (let i = zip.length - 22; i >= minOffset; i--) {
        if (zip.readUInt32LE(i) === 0x06054b50) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset < 0) return null;

    const totalEntries = zip.readUInt16LE(eocdOffset + 10);
    let cdOffset = zip.readUInt32LE(eocdOffset + 16);

    for (let idx = 0; idx < totalEntries; idx++) {
        if (cdOffset + 46 > zip.length || zip.readUInt32LE(cdOffset) !== 0x02014b50) break;
        const compression = zip.readUInt16LE(cdOffset + 10);
        const compressedSize = zip.readUInt32LE(cdOffset + 20);
        const fileNameLen = zip.readUInt16LE(cdOffset + 28);
        const extraLen = zip.readUInt16LE(cdOffset + 30);
        const commentLen = zip.readUInt16LE(cdOffset + 32);
        const localHeaderOffset = zip.readUInt32LE(cdOffset + 42);
        const name = zip.toString('utf8', cdOffset + 46, cdOffset + 46 + fileNameLen);
        cdOffset += 46 + fileNameLen + extraLen + commentLen;

        if (name !== targetName) continue;
        if (localHeaderOffset + 30 > zip.length || zip.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
            return null;
        }
        const localNameLen = zip.readUInt16LE(localHeaderOffset + 26);
        const localExtraLen = zip.readUInt16LE(localHeaderOffset + 28);
        const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
        const compressedData = zip.subarray(dataStart, dataStart + compressedSize);
        if (compression === 0) {
            if (compressedData.length > MAX_DECOMPRESSED_BYTES) throw new Error('DOCX entry exceeds decompression limit');
            return Buffer.from(compressedData);
        }
        // 限制解压输出上限，防 zip bomb 把 word/document.xml 解压成数百 MB 撑爆进程内存
        if (compression === 8) return inflateRawSync(compressedData, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
        return null;
    }
    return null;
}

function extractDocxText(buffer: Buffer): string {
    let xmlBuf: Buffer | null = null;
    try {
        xmlBuf = extractZipEntry(buffer, 'word/document.xml');
    } catch {
        throw createApiError({ statusCode: 400, statusMessage: 'DOCX 文件解析失败：压缩包损坏或格式不受支持' });
    }
    if (!xmlBuf) {
        throw createApiError({ statusCode: 400, statusMessage: '无效的 DOCX 文件（缺少 word/document.xml）' });
    }
    const xml = xmlBuf.toString('utf8');
    // 将段落边界与制表符还原为换行/空格，再提取 <w:t> 文本节点
    const withBreaks = xml
        .replace(/<w:br[^>]*\/>/gi, '\n')
        .replace(/<w:tab[^>]*\/>/gi, '\t')
        .replace(/<\/w:p>/gi, '\n\n')
        .replace(/<\/w:tc>/gi, '\t')
        .replace(/<\/w:tr>/gi, '\n');

    const textParts: string[] = [];
    const matches = withBreaks.matchAll(/<w:t(?:\s+[^>]*)?>([\s\S]*?)<\/w:t>|(\n+|\t)/g);
    for (const match of matches) {
        if (match[1] !== undefined) textParts.push(decodeEntities(match[1]));
        else if (match[2] !== undefined) textParts.push(match[2]);
    }
    return textParts
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function decodePdfLiteralString(raw: string): string {
    let out = '';
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i]!;
        if (ch !== '\\') {
            out += ch;
            continue;
        }
        const next = raw[++i];
        if (!next) break;
        if (next === 'n') out += '\n';
        else if (next === 'r') out += '\r';
        else if (next === 't') out += '\t';
        else if (next === 'b') out += '\b';
        else if (next === 'f') out += '\f';
        else if (next === '(' || next === ')' || next === '\\') out += next;
        else if (next === '\n' || next === '\r') {
            if (next === '\r' && raw[i + 1] === '\n') i++;
        } else if (next >= '0' && next <= '7') {
            let oct = next;
            for (let k = 0; k < 2 && raw[i + 1] && raw[i + 1]! >= '0' && raw[i + 1]! <= '7'; k++) {
                oct += raw[++i]!;
            }
            out += String.fromCharCode(Number.parseInt(oct, 8));
        } else {
            out += next;
        }
    }
    return out;
}

function decodePdfHexString(hex: string): string {
    const cleaned = hex.replace(/\s+/g, '');
    if (!cleaned) return '';
    const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
    const bytes = Buffer.from(padded, 'hex');
    if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        // UTF-16BE BOM
        let str = '';
        for (let i = 2; i + 1 < bytes.length; i += 2) {
            str += String.fromCharCode((bytes[i]! << 8) | bytes[i + 1]!);
        }
        return str;
    }
    return bytes.toString('latin1');
}

function extractTextTokensFromPdfContent(content: string): string[] {
    const out: string[] = [];
    // 提取 BT...ET 文本块中的 (...) Tj / [...] TJ / <...> Tj 操作数
    let i = 0;
    while (i < content.length) {
        const ch = content[i]!;
        if (ch === '(') {
            let depth = 1;
            let buf = '';
            i++;
            while (i < content.length && depth > 0) {
                const cur = content[i]!;
                if (cur === '\\') {
                    buf += cur + (content[i + 1] ?? '');
                    i += 2;
                    continue;
                }
                if (cur === '(') depth++;
                else if (cur === ')') {
                    depth--;
                    if (depth === 0) break;
                }
                buf += cur;
                i++;
            }
            const rest = content.slice(i + 1, i + 12);
            if (/^\s*(?:Tj|'|")/.test(rest) || /^\s*-?\d/.test(rest) || rest.trimStart().startsWith('(') || rest.trimStart().startsWith(']')) {
                const decoded = decodePdfLiteralString(buf);
                if (decoded.trim()) out.push(decoded);
            }
        } else if (ch === '<' && content[i + 1] !== '<') {
            const end = content.indexOf('>', i + 1);
            if (end > i + 1) {
                const hex = content.slice(i + 1, end);
                if (/^[0-9a-fA-F\s]+$/.test(hex)) {
                    const decoded = decodePdfHexString(hex);
                    if (decoded.trim()) out.push(decoded);
                }
                i = end;
            }
        }
        i++;
    }
    return out;
}

const MAX_PDF_STREAMS = 2000;
const MAX_PDF_TOTAL_DECOMPRESSED_BYTES = 32 * 1024 * 1024;

function extractPdfText(buffer: Buffer): string {
    const raw = buffer.toString('latin1');
    if (!raw.startsWith('%PDF-')) {
        throw createApiError({ statusCode: 400, statusMessage: '无效的 PDF 文件头' });
    }

    const segments: string[] = [];
    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let match: RegExpExecArray | null;
    let streamCount = 0;
    let totalDecompressedBytes = 0;
    while ((match = streamRegex.exec(raw)) !== null) {
        streamCount += 1;
        if (streamCount > MAX_PDF_STREAMS) {
            throw createApiError({ statusCode: 400, statusMessage: 'PDF 内容流数量过多，请拆分后上传' });
        }
        const streamSlice = Buffer.from(match[1] ?? '', 'latin1');
        let decodedStream: string | null = null;
        try {
            const inflated = inflateSync(streamSlice, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
            totalDecompressedBytes += inflated.byteLength;
            if (totalDecompressedBytes > MAX_PDF_TOTAL_DECOMPRESSED_BYTES) {
                throw createApiError({ statusCode: 400, statusMessage: 'PDF 解压总体积过大，请拆分后上传' });
            }
            decodedStream = inflated.toString('latin1');
        } catch (error) {
            if (error && typeof error === 'object' && 'statusCode' in error) throw error;
            decodedStream = match[1] ?? null;
        }
        if (!decodedStream) continue;
        if (decodedStream.includes('BT') || decodedStream.includes('Tj') || decodedStream.includes('TJ')) {
            const tokens = extractTextTokensFromPdfContent(decodedStream);
            if (tokens.length) segments.push(tokens.join(' ').replace(/\s+/g, ' ').trim());
        }
    }

    const joined = segments.join('\n\n').trim();
    if (!joined) {
        throw createApiError({
            statusCode: 400,
            statusMessage: '未能从 PDF 提取出文本内容（可能是扫描图片版或使用复杂字体的 PDF，建议先转为 Markdown/TXT/DOCX）',
        });
    }
    return joined;
}

function extractHtmlText(html: string): string {
    const cleaned = html
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<\/?(?:p|div|section|article|h[1-6]|li|tr|blockquote|pre|br|hr)[^>]*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');
    return decodeEntities(cleaned)
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function formatCsvText(raw: string, delimiter: ',' | '\t'): string {
    const lines = raw
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
    if (!lines.length) return '';
    const parseLine = (line: string): string[] => {
        if (delimiter === '\t') return line.split('\t').map((c) => c.trim());
        const cells: string[] = [];
        let cur = '';
        let inQuotes = false;
        for (let i = 0; i < line.length; i++) {
            const ch = line[i]!;
            if (ch === '"') {
                if (inQuotes && line[i + 1] === '"') {
                    cur += '"';
                    i++;
                } else {
                    inQuotes = !inQuotes;
                }
            } else if (ch === ',' && !inQuotes) {
                cells.push(cur.trim());
                cur = '';
            } else {
                cur += ch;
            }
        }
        cells.push(cur.trim());
        return cells;
    };

    const headers = parseLine(lines[0]!);
    if (lines.length === 1) return headers.join(' | ');

    const rows: string[] = [];
    for (let idx = 1; idx < lines.length; idx++) {
        const vals = parseLine(lines[idx]!);
        const pairs = vals.map((v, colIdx) => `${headers[colIdx] || `col_${colIdx + 1}`}: ${v}`).filter((s) => !s.endsWith(': '));
        if (pairs.length) rows.push(pairs.join('；'));
    }
    return rows.join('\n\n') || raw;
}

/**
 * 解析多格式文档为规范化纯文本：支持 TXT / Markdown / CSV / TSV / JSON / HTML / DOCX / PDF。
 */
export function extractDocumentText(buffer: Buffer, options: { filename?: string; mimeType?: string } = {}): ParsedDocument {
    const ext = getExtension(options.filename);
    const mime = (options.mimeType ?? '').toLowerCase();

    if (ext && !SUPPORTED_EXTENSIONS.has(ext) && !mime.startsWith('text/')) {
        throw createApiError({
            statusCode: 400,
            statusMessage: `暂不支持 .${ext} 格式文档（支持 txt/md/csv/tsv/json/html/docx/pdf）`,
        });
    }

    if (ext === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
        return { text: extractDocxText(buffer), format: 'docx' };
    }

    if (ext === 'pdf' || mime === 'application/pdf') {
        return { text: extractPdfText(buffer), format: 'pdf' };
    }

    const utf8 = buffer.toString('utf8').replace(/\r\n?/g, '\n');
    // 若无明确文档扩展名，检查是否存在大量 NUL 字节，防止任意二进制文件混入向量库
    if (utf8.includes('\u0000')) {
        throw createApiError({ statusCode: 400, statusMessage: '检测到二进制文件内容，请上传文本或常见办公文档格式' });
    }

    if (ext === 'html' || ext === 'htm' || ext === 'xhtml' || mime === 'text/html') {
        return { text: extractHtmlText(utf8), format: 'html' };
    }
    if (ext === 'csv' || mime === 'text/csv') {
        return { text: formatCsvText(utf8, ','), format: 'csv' };
    }
    if (ext === 'tsv' || mime === 'text/tab-separated-values') {
        return { text: formatCsvText(utf8, '\t'), format: 'csv' };
    }
    if (ext === 'json' || mime === 'application/json') {
        try {
            return { text: JSON.stringify(JSON.parse(utf8), null, 2), format: 'json' };
        } catch {
            return { text: utf8, format: 'json' };
        }
    }
    if (ext === 'md' || ext === 'markdown') {
        return { text: utf8, format: 'markdown' };
    }
    return { text: utf8, format: 'text' };
}
