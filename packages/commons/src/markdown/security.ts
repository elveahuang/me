import type { ComarkPlugin } from '@comark/vue';
import security from '@comark/vue/plugins/security';

/**
 * Markdown 渲染的安全基线（Web 与 Mobile 共用）。
 *
 * `@comark/vue` 默认启用原始 HTML，内置的 security 插件只移除事件属性与
 * `javascript:` / `data:` 链接，`<script>`、`<iframe>`、`<meta http-equiv=refresh>`、`<base>`
 * 等标签会原样进入渲染树。聊天文本来自用户与模型输出（模型输出可被知识库文档、
 * 工具返回内容诱导），资讯正文经 SSR 输出给所有访客，因此每个 `<Markdown>` 渲染点
 * 都必须附带这份插件。新增渲染点请通过 `secureMarkdownPlugins()` 取插件列表，不要手写。
 */
export const BLOCKED_HTML_TAGS = [
    'script',
    'style',
    'iframe',
    'frame',
    'frameset',
    'object',
    'embed',
    'applet',
    'form',
    'input',
    'button',
    'textarea',
    'select',
    'option',
    'link',
    'meta',
    'base',
    'svg',
    'math',
    'video',
    'audio',
    'source',
    'track',
    'portal',
    'template',
    'noscript',
    'html',
    'head',
    'body',
    'title',
    'dialog',
    'marquee',
] as const;

type SecurityPlugin = ComarkPlugin;

/** 带屏蔽列表的 security 插件实例；内置的默认实例仍先执行，负责属性与链接协议 */
export function markdownSecurityPlugin(): SecurityPlugin {
    return security({ blockedTags: [...BLOCKED_HTML_TAGS] });
}

/**
 * 安全的 Markdown 插件列表：第一项固定为 security，其后追加调用方自己的插件
 * （如 json-render）。
 */
export function secureMarkdownPlugins<T extends ComarkPlugin = never>(...extra: [T] extends [never] ? [] : T[]): SecurityPlugin[] {
    return [markdownSecurityPlugin(), ...(extra as SecurityPlugin[])];
}
