// ============================================================
// 媒体地址识别与消毒（Web / Mobile 共用，零 DOM 依赖）
// ============================================================

/**
 * 站内附件地址识别：仅接受 `/api/attachments/{id}/raw` 形态，返回附件 id。
 * 附件 id 来自模型/历史内容，不可被信任，因此后续请求必须 encodeURIComponent。
 */
export function attachmentIdOf(url: string): string | null {
    return /^\/api\/attachments\/([^/]+)\/raw$/.exec(url)?.[1] ?? null;
}

/**
 * 校验可渲染/可下载的媒体地址：
 * - 仅允许 http(s) 绝对地址与站内相对路径；
 * - 拒绝 javascript: / data: 等协议与协议相对地址（//host、/\host）；
 * 返回规范化后的地址，空串表示不允许渲染。
 */
export function sanitizeMediaUrl(url: string | null | undefined): string {
    const value = (url ?? '').trim();
    if (!value) return '';
    if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return /^https?:/i.test(value) ? value : '';
    if (value.startsWith('//') || value.startsWith('/\\')) return '';
    return value;
}
