<script setup lang="ts">
import { Markdown } from '@comark/vue';
import jsonRender from '@comark/vue/plugins/json-render';
import { secureMarkdownPlugins } from '@commons/markdown-security';
import { computed, onBeforeUnmount, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { uiComponents } from '~/utils/json-ui';

const { t } = useI18n();

const props = defineProps<{ message: { id?: string; role: string; parts?: unknown[] } }>();

const isUser = computed(() => props.message.role === 'user');
const reasoningExpanded = ref(false);
const copied = ref(false);
const copyFailed = ref(false);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;

// security 插件移除原始 HTML 中的危险标签（聊天文本来自用户与模型输出，不可信）；
// json-render 插件把 Markdown 中的 ```json-render 代码块渲染成生成式 UI 组件
const plugins = secureMarkdownPlugins(jsonRender());

type Segment =
    | { kind: 'text'; value: string }
    | { kind: 'reasoning'; value: string }
    | { kind: 'tool'; value: string }
    | { kind: 'file'; value: string; url: string; mediaType: string; isImage: boolean };

const asText = (v: unknown) => (typeof v === 'string' ? v : '');

interface RawMessagePart {
    type?: unknown;
    /** TanStack AI TextPart / ThinkingPart */
    content?: unknown;
    /** TanStack AI ImagePart / DocumentPart */
    source?: { type?: unknown; value?: unknown; mimeType?: unknown };
    /** TanStack AI ToolCallPart */
    name?: unknown;
    id?: unknown;
    state?: unknown;
    metadata?: { filename?: unknown; attachmentId?: unknown };
}

const segments = computed<Segment[]>(() => {
    const out: Segment[] = [];
    for (const rawPart of props.message.parts ?? []) {
        if (!rawPart || typeof rawPart !== 'object') continue;
        const part = rawPart as RawMessagePart;
        const type = typeof part.type === 'string' ? part.type : '';
        if (type === 'text') {
            const text = asText(part.content);
            if (text.trim()) out.push({ kind: 'text', value: text });
        } else if (type === 'thinking') {
            const text = asText(part.content);
            if (text.trim()) out.push({ kind: 'reasoning', value: text });
        } else if (type === 'image' || type === 'document' || type === 'audio' || type === 'video') {
            // 用户发送的附件：历史里存的是稳定地址（公开桶公网地址或站内下载路径）。
            const url = asText(part.source?.value);
            if (!url) continue;
            const mediaType =
                typeof part.source?.mimeType === 'string' && part.source.mimeType
                    ? part.source.mimeType
                    : type === 'image'
                      ? 'image/*'
                      : 'application/octet-stream';
            const filename = typeof part.metadata?.filename === 'string' ? part.metadata.filename : '';
            out.push({
                kind: 'file',
                value: filename || t('chat.attachedFile'),
                url,
                mediaType,
                isImage: mediaType.startsWith('image/') || type === 'image',
            });
        } else if (type === 'tool-call') {
            const name = asText(part.name) || t('chat.toolCall');
            const failed = part.state === 'error' || part.state === 'output-error';
            out.push({ kind: 'tool', value: failed ? t('chat.toolFailed', { name }) : name });
        }
    }
    return out;
});

const toolNames = computed(() => [...new Set(segments.value.filter((s) => s.kind === 'tool').map((s) => s.value))]);
const hasText = computed(() => segments.value.some((s) => s.kind === 'text'));

const imagePreview = ref('');

/** 复制结果的短暂反馈：成功与失败共用一个定时器，2 秒后各自复位 */
function flashCopy(ok: boolean) {
    copied.value = ok;
    copyFailed.value = !ok;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
        copied.value = false;
        copyFailed.value = false;
    }, 2000);
}

async function copyMessageText() {
    const texts = segments.value
        .filter((s): s is { kind: 'text'; value: string } => s.kind === 'text')
        .map((s) => s.value)
        .join('\n');
    if (!texts) return;
    try {
        await navigator.clipboard.writeText(texts);
        flashCopy(true);
    } catch {
        // 剪贴板在非安全上下文或被拒权限下会直接 reject（https 之外的域名、部分内网部署）。
        // 静默吞掉的界面表现是「点了完全没反应」，用户只会反复点，所以失败也要回一声。
        flashCopy(false);
    }
}

// 组件卸载（如切换会话/清空记录）时清理，避免定时器在销毁后回写已失效状态
onBeforeUnmount(() => {
    if (copiedTimer) clearTimeout(copiedTimer);
});
</script>

<template>
    <div :class="['group flex w-full items-start gap-2.5', isUser ? 'flex-row-reverse' : 'flex-row']">
        <!-- 角色小头像 -->
        <div
            :class="[
                'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs shadow-2xs select-none',
                isUser ? 'app-bg-brand-soft app-text-brand-text' : 'app-bg-surface-3 app-text-muted app-border-line border',
            ]"
        >
            {{ isUser ? '👤' : '🤖' }}
        </div>

        <div :class="['relative max-w-[85%] px-4 py-3 text-sm leading-relaxed', isUser ? 'app-bubble-user' : 'app-bubble-assistant']">
            <!-- 工具调用标记 -->
            <div v-if="!isUser && toolNames.length" class="mb-2.5 flex flex-wrap gap-1.5">
                <UBadge color="neutral" variant="soft" size="xs" v-for="name in toolNames" :key="name" class="app-text-xxs rounded-full">
                    🔧 {{ name }}
                </UBadge>
            </div>

            <template v-for="(seg, i) in segments" :key="i">
                <!-- 思考过程 (Reasoning) -->
                <div
                    v-if="seg.kind === 'reasoning'"
                    class="my-1 mb-2.5 overflow-hidden rounded-xl border text-xs shadow-2xs backdrop-blur-xs transition-all"
                    style="
                        border-color: color-mix(in oklab, var(--app-info-color) 30%, transparent);
                        background-color: color-mix(in oklab, var(--app-info-color) 8%, transparent);
                    "
                >
                    <button
                        type="button"
                        class="flex w-full items-center justify-between px-3 py-2 text-left font-medium select-none hover:opacity-90"
                        style="color: var(--app-info-color)"
                        @click="reasoningExpanded = !reasoningExpanded"
                    >
                        <div class="flex items-center gap-2">
                            <span class="text-sm">💭</span>
                            <span class="font-bold">{{ t('chat.reasoning') }}</span>
                            <UBadge color="neutral" variant="soft" size="xs" class="app-text-xxs rounded-full py-0.5">Deep Thinking</UBadge>
                        </div>
                        <span class="text-xs transition-transform duration-200" :class="{ 'rotate-180': reasoningExpanded }"> ▼ </span>
                    </button>
                    <div
                        v-show="reasoningExpanded"
                        class="app-text-soft max-h-60 overflow-y-auto px-3 py-2.5 font-mono text-xs leading-relaxed whitespace-pre-wrap"
                        style="border-top: 1px solid color-mix(in oklab, var(--app-info-color) 20%, transparent)"
                    >
                        {{ seg.value }}
                    </div>
                </div>

                <!-- 正文 (Markdown + json-render 生成式 UI) -->
                <Suspense v-else-if="seg.kind === 'text'">
                    <Markdown :value="seg.value as string" :plugins="plugins" :components="uiComponents" class="markdown-body" />
                    <template #fallback>
                        <span class="whitespace-pre-wrap">{{ seg.value }}</span>
                    </template>
                </Suspense>

                <!-- 用户发送的附件：图片内联可点开大图，其他文件提供下载入口 -->
                <div v-else-if="seg.kind === 'file'" class="my-1.5 flex flex-wrap gap-2">
                    <button
                        v-if="seg.isImage"
                        type="button"
                        class="overflow-hidden rounded-xl border"
                        style="border-color: var(--app-border-color-subtle); max-width: 16rem"
                        :title="seg.value"
                        @click="imagePreview = seg.url"
                    >
                        <img :src="seg.url" :alt="seg.value" class="max-h-48 object-cover" />
                    </button>
                    <a
                        v-else
                        :href="seg.url"
                        target="_blank"
                        rel="noopener"
                        class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex max-w-[16rem] items-center gap-1 rounded-full border px-2 py-1.5 leading-normal font-semibold hover:opacity-90"
                        :title="seg.value"
                        download
                    >
                        <AppIcon name="file-outline" :size="14" />
                        <span class="truncate">{{ seg.value }}</span>
                        <span class="app-text-faint app-text-xxs">{{ t('chat.downloadFile') }}</span>
                    </a>
                </div>
            </template>

            <!-- 复制操作按钮（在消息上悬停展示） -->
            <button
                v-if="hasText"
                type="button"
                :class="[
                    'app-hover-reveal app-text-xxs absolute -bottom-3 flex items-center gap-1 rounded-md border px-2 py-0.5 font-medium shadow-xs transition-all',
                    isUser ? 'left-2' : 'right-2',
                ]"
                :style="
                    copied
                        ? { borderColor: 'var(--app-success-color)', backgroundColor: 'var(--app-surface)', color: 'var(--app-success-color)' }
                        : copyFailed
                          ? { borderColor: 'var(--app-error-color)', backgroundColor: 'var(--app-surface)', color: 'var(--app-error-color)' }
                          : { borderColor: 'var(--app-border-color-subtle)', backgroundColor: 'var(--app-surface)', color: 'var(--app-text-color-muted)' }
                "
                :title="copyFailed ? t('common.copyFailed') : t('common.copy')"
                @click="copyMessageText"
            >
                <span>{{ copied ? '✓' : copyFailed ? '!' : '📋' }}</span>
                <span>{{ copied ? t('common.copied') : copyFailed ? t('common.copyFailed') : t('common.copy') }}</span>
            </button>

            <span v-if="!segments.length" class="app-text-faint">…</span>
        </div>

        <!-- 附件图片大图预览 -->
        <UModal
            :open="!!imagePreview"
            :title="t('chat.imagePreview')"
            :ui="{ content: 'w-auto max-w-fit bg-transparent ring-0 shadow-none' }"
            @update:open="(value: boolean) => !value && (imagePreview = '')"
        >
            <template #body>
                <img :src="imagePreview" :alt="t('chat.imagePreview')" class="max-h-[85vh] max-w-[90vw] rounded-xl object-contain" />
            </template>
        </UModal>
    </div>
</template>
