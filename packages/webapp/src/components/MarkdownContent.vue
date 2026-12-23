<script setup lang="ts">
import { Markdown } from '@comark/vue';
import { secureMarkdownPlugins } from '@commons/markdown';

/**
 * 内容页 Markdown 渲染（资讯正文 / 公告内容共用）。
 * 只启用基础 Markdown：资讯来自管理端，不启用 json-render 等生成式 UI 插件，
 * 避免运营内容意外触发聊天用的组件目录。
 * security 插件不可省略：正文经 SSR 输出给所有访客，原始 HTML 中的危险标签必须移除。
 */
defineProps<{ value: string }>();

const plugins = secureMarkdownPlugins();
</script>

<template>
    <Suspense>
        <Markdown :value="value || ''" :plugins="plugins" :streaming="false" class="markdown-body" />
        <template #fallback>
            <div class="whitespace-pre-wrap">{{ value }}</div>
        </template>
    </Suspense>
</template>
