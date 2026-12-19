<script setup lang="ts">
import { Markdown } from '@comark/vue';
import { secureMarkdownPlugins } from '@commons/markdown-security';

/**
 * 移动端内容页 Markdown 渲染（资讯正文）。
 * 不启用 json-render 插件：运营内容不需要生成式 UI，保持渲染可控。
 * security 插件不可省略：原始 HTML 中的危险标签必须移除。
 */
defineProps<{ value: string }>();

const plugins = secureMarkdownPlugins();
</script>

<template>
    <Suspense>
        <Markdown :value="value || ''" :plugins="plugins" class="markdown-body" style="font-size: var(--app-font-size-xs)" />
        <template #fallback>
            <div class="text-xs whitespace-pre-wrap">{{ value }}</div>
        </template>
    </Suspense>
</template>
