import { and, eq } from 'drizzle-orm';
import { Readable } from 'node:stream';
import { attachments } from '../db/schema';
import { auth } from './auth';
import { db } from './db';
import { errorLogFields, logger } from './logger';
import { getObject, resolveStoredStorageConfig } from './storage';

const BODY_STALL_TIMEOUT_MS = 30_000;

function jsonError(statusCode: number, statusMessage: string): Response {
    return new Response(JSON.stringify({ statusCode, statusMessage, stack: [], data: undefined }), {
        status: statusCode,
        headers: { 'content-type': 'application/json; charset=utf-8' },
    });
}

/**
 * 附件下载代理（直接返回 Web Response 流）。
 *
 * 用 Readable.toWeb 直接桥接为 ReadableStream，保持下载流式与内存有界，
 * 避免整文件先缓冲进内存再返回。
 */
export async function streamAttachmentRaw(request: Request, id: string): Promise<Response> {
    try {
        const session = await auth.api.getSession({ headers: request.headers });
        if (!session) return jsonError(401, '请先登录');
        const user = session.user as { banned?: boolean | null; banExpires?: Date | string | null };
        if (user.banned) {
            const expiresAt = user.banExpires ? new Date(user.banExpires).getTime() : null;
            if (expiresAt === null || Number.isNaN(expiresAt) || expiresAt > Date.now()) {
                return jsonError(403, '账号已被封禁');
            }
        }

        const [row] = await db
            .select()
            .from(attachments)
            .where(and(eq(attachments.id, id), eq(attachments.userId, session.user.id)));
        if (!row) return jsonError(404, '附件不存在');

        const config = await resolveStoredStorageConfig(row.storageConfigId);
        let object: Awaited<ReturnType<typeof getObject>>;
        try {
            object = await getObject(config, row.objectKey);
        } catch (error) {
            logger.error('attachments.raw_read_failed', { attachmentId: row.id, ...errorLogFields(error) });
            return jsonError(502, '文件暂时无法读取，请稍后重试');
        }

        const nodeBody = object.Body as unknown as
            (NodeJS.ReadableStream & { destroy?: () => void; setTimeout?: (ms: number, cb: () => void) => void }) | undefined;
        if (!nodeBody) return jsonError(502, '对象存储未返回文件内容');

        const headers = new Headers();
        headers.set('Content-Type', object.ContentType || row.mimeType || 'application/octet-stream');
        if (object.ContentLength) headers.set('Content-Length', String(Number(object.ContentLength)));
        headers.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(row.filename)}`);
        headers.set('Cache-Control', 'private, max-age=300');
        headers.set('X-Content-Type-Options', 'nosniff');
        headers.set('Content-Security-Policy', "default-src 'none'; sandbox");

        nodeBody.setTimeout?.(BODY_STALL_TIMEOUT_MS, () => {
            logger.error('attachments.raw_body_stalled', { attachmentId: row.id });
            nodeBody.destroy?.();
        });

        const webStream = Readable.toWeb(nodeBody as unknown as Readable) as ReadableStream<Uint8Array>;
        return new Response(webStream, { status: 200, headers });
    } catch (error) {
        logger.error('attachments.raw_proxy_failed', errorLogFields(error));
        return jsonError(500, '服务器内部错误');
    }
}
