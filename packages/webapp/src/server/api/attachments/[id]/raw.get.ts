import { defineEventHandler } from 'h3';
import { streamAttachmentRaw } from '../../../utils/raw-attachment';

/** 附件下载代理：通过 Web Response 直接流式返回，避免在内存中缓冲整个文件。 */
export default defineEventHandler(async (event) => {
    const id = event.context.params?.id;
    if (!id) {
        return new Response(JSON.stringify({ statusCode: 400, statusMessage: '缺少附件 ID', stack: [] }), {
            status: 400,
            headers: { 'content-type': 'application/json; charset=utf-8' },
        });
    }
    const request = (event as unknown as { web?: { request?: Request } }).web?.request;
    if (request) {
        return streamAttachmentRaw(request, id);
    }
    // fallback: build a minimal Request-like headers carrier when event has no original web request
    const headers = new Headers();
    const cookie = event.headers.get('cookie');
    if (cookie) headers.set('cookie', cookie);
    const authorization = event.headers.get('authorization');
    if (authorization) headers.set('authorization', authorization);
    return streamAttachmentRaw(new Request('http://localhost/api/attachments/' + encodeURIComponent(id) + '/raw', { headers }), id);
});
