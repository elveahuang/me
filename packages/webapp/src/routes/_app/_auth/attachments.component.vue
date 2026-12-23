<script setup lang="ts">
import {
    ATTACHMENT_CATEGORIES,
    extractApiError,
    formatBytes,
    formatDate,
    presetLabelOf,
    presetText,
    type AttachmentRecord,
    type AttachmentsResponse,
} from '@commons/contract';
import { queryKeys } from '@commons/query';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { attachmentsListQueryOptions } from '~/lib/queries';
import { uploadAttachmentFile, type UploadLabels } from '~/lib/upload';
import { Route } from './attachments';
const { confirmDialog } = useConfirm();

const { t, locale } = useI18n();
const uploadLabels: UploadLabels = {
    nameRequired: t('attachments.uploadFileNoName'),
    fileEmpty: t('attachments.uploadFileEmpty'),
    fileTooLarge: (maxMb) => t('attachments.uploadFileTooLarge', { maxMb }),
    mimeTypeNotAllowed: (mimeType) => t('attachments.uploadFileMimeNotAllowed', { mimeType }),
    uploadTimeout: t('attachments.uploadTimeout'),
};
const loaderData = Route.useLoaderData();
const queryClient = useQueryClient();

const initialData = loaderData.value;
const page = ref(1);
const pageSize = 12;
const uploading = ref(false);
const error = ref('');
const { success, flashSuccess } = useFlashSuccess();
const keyword = ref('');
const debouncedKeyword = ref('');
const category = ref('all');
const fileInput = ref<HTMLInputElement | null>(null);
const dragActive = ref(false);
const uploadCategory = ref('chat');
const previewUrl = ref('');

const listQuery = useQuery(() => ({
    ...attachmentsListQueryOptions(
        {
            page: page.value,
            pageSize,
            category: category.value === 'all' ? '' : category.value,
            keyword: debouncedKeyword.value,
        },
        Boolean(initialData),
    ),
    initialData: initialData ?? undefined,
    placeholderData: keepPreviousData,
}));

const attachments = computed<AttachmentRecord[]>(() => listQuery.data.value?.attachments ?? []);
const total = computed(() => listQuery.data.value?.total ?? 0);
const loading = computed(() => listQuery.isPending.value && !listQuery.data.value);
/** 只有列表加载失败才提供「重试」；上传失败的提示点重试只会把消息清掉，掩盖真实原因 */
const loadFailed = computed(() => Boolean(listQuery.error.value));
const loadError = computed(() => (listQuery.error.value ? extractApiError(listQuery.error.value, t('common.loadFailed')) : ''));
const displayError = computed(() => error.value || loadError.value);

/** 全量分类占用（不随筛选变化，便于稳定展示空间去向） */
const stats = computed<NonNullable<AttachmentsResponse['stats']>>(
    () => listQuery.data.value?.stats ?? initialData?.stats ?? { totalCount: 0, totalBytes: 0, byCategory: [] },
);

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
const canUpload = computed(() => !uploading.value);

/** 各分类的数量，用于筛选按钮角标 */
const categoryCounts = computed(() => {
    const map = new Map<string, number>();
    for (const row of stats.value.byCategory) map.set(row.category, row.count);
    return map;
});

/** 概要文案：总数 + 占用体积（+ 筛选结果条数），在脚本内拼装以保证 i18n 一致 */
const summaryText = computed(() => {
    let text = t('attachments.totalCount', { n: stats.value.totalCount });
    if (stats.value.totalBytes) text += ` · ${formatBytes(stats.value.totalBytes)}`;
    if (total.value !== stats.value.totalCount) text += ` · ${t('attachments.filteredCount', { n: total.value })}`;
    return text;
});

/** 分类占用占比对应的进度条宽度；占比过小时保留可见宽度 */
function usageWidth(bytes: number): string {
    if (!stats.value.totalBytes) return '0%';
    return `${Math.max(2, Math.round((bytes / stats.value.totalBytes) * 100))}%`;
}

function load() {
    void listQuery.refetch();
}

/** 搜索防抖：输入停顿 300ms 后再把新关键字写入查询键；组件卸载自动清理 */
let searchTimer: ReturnType<typeof setTimeout> | null = null;
watch(keyword, (value) => {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
        debouncedKeyword.value = value;
        page.value = 1;
    }, 300);
});

onBeforeUnmount(() => {
    if (searchTimer) clearTimeout(searchTimer);
});

watch(category, () => {
    page.value = 1;
});

function goPage(next: number) {
    if (next < 1 || next > totalPages.value) return;
    page.value = next;
}

function pickFile() {
    fileInput.value?.click();
}

async function onFileChange(event: Event) {
    const input = event.target as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    if (files.length) await uploadFiles(files);
    input.value = '';
}

async function uploadFiles(files: File[]) {
    if (!files.length) return;
    /** 拖拽/再次选文件绕过了工具栏按钮的 disabled：两条上传循环并发时，先结束的一条会过早复位 uploading，
     *  后结束的一条又覆盖前一条的成功/失败提示。这里明确拒绝而不是静默丢弃这一批文件。 */
    if (uploading.value) {
        error.value = t('attachments.uploadBusy');
        return;
    }
    uploading.value = true;
    error.value = '';
    success.value = '';
    let done = 0;
    const failures: string[] = [];
    for (const file of files) {
        try {
            await uploadAttachmentFile(file, uploadCategory.value, uploadLabels);
            done += 1;
        } catch (e) {
            failures.push(`${file.name}${t('common.colon')}${extractApiError(e, t('common.error'))}`);
        }
    }
    uploading.value = false;
    if (done) {
        flashSuccess(t('attachments.uploadedCount', { n: done }));
        page.value = 1;
        await queryClient.invalidateQueries({ queryKey: queryKeys.attachments.all });
    }
    if (failures.length) error.value = failures.join(t('common.listSep'));
}

function onDrop(event: DragEvent) {
    dragActive.value = false;
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (files.length) void uploadFiles(files);
}

const deleteMutation = useMutation({
    mutationFn: (id: string) => $fetch(`/api/attachments/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: async (_data, id) => {
        flashSuccess(t('common.deleted'));
        if (attachments.value.length === 1 && page.value > 1) page.value -= 1;
        await queryClient.invalidateQueries({ queryKey: queryKeys.attachments.all });
        void id;
    },
    onError: (e) => {
        error.value = extractApiError(e, t('common.error'));
    },
});

async function remove(item: AttachmentRecord) {
    if (!(await confirmDialog(t('attachments.deleteConfirm', { name: item.filename })))) return;
    deleteMutation.mutate(item.id);
}

async function download(item: AttachmentRecord) {
    try {
        const res = await $fetch<{ url: string }>(`/api/attachments/${encodeURIComponent(item.id)}/url`, { query: { download: '1' } });
        if (!res.url) throw new Error('empty');
        window.open(res.url, '_blank', 'noopener');
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

async function copyLink(item: AttachmentRecord) {
    try {
        const res = await $fetch<{ url: string }>(`/api/attachments/${encodeURIComponent(item.id)}/url`);
        if (!res.url) throw new Error('empty');
        await navigator.clipboard.writeText(res.url);
        flashSuccess(t('common.copied'));
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

function preview(item: AttachmentRecord) {
    if (!item.url) return;
    previewUrl.value = item.url;
}

const categoryLabel = (value: string) => presetLabelOf(ATTACHMENT_CATEGORIES, value, locale.value);

/** 分类筛选 chip：展示名按当前语言从契约取，英文界面不露出中文枚举 */
const categoryChips = computed(() => [
    { value: 'all', label: t('common.all') },
    ...ATTACHMENT_CATEGORIES.map((item) => ({ value: item.value, label: presetText(item, locale.value) })),
]);

/** 按 MIME 选择图标，让列表在无缩略图时也能快速区分文件类型 */
function iconFor(mime: string): string {
    if (mime.startsWith('image/')) return 'file-image-outline';
    if (mime === 'application/pdf') return 'file-pdf-box';
    if (mime.includes('word')) return 'file-word-outline';
    if (mime.includes('excel') || mime.includes('spreadsheet')) return 'file-excel-outline';
    if (mime.includes('zip') || mime.includes('compressed')) return 'zip-box-outline';
    if (mime.startsWith('audio/')) return 'music-box-outline';
    if (mime.startsWith('video/')) return 'video-outline';
    return 'file-outline';
}
</script>

<template>
    <div class="space-y-6">
        <div class="flex flex-wrap items-start justify-between gap-3">
            <div>
                <h1 class="text-2xl font-black tracking-tight">{{ t('attachments.title') }}</h1>
                <p class="app-text-faint mt-1 text-xs">{{ t('attachments.subtitle') }}</p>
            </div>
            <div class="flex items-center gap-2">
                <select
                    v-model="uploadCategory"
                    class="app-border-line app-bg-surface app-text-strong w-auto rounded-md border px-3 py-2 text-xs transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                    :aria-label="t('attachments.categorySelect')"
                >
                    <option v-for="c in ATTACHMENT_CATEGORIES" :key="c.value" :value="c.value">{{ presetText(c, locale) }}</option>
                </select>
                <UButton color="primary" variant="solid" type="button" :disabled="!canUpload" @click="pickFile">
                    <AppIcon name="tray-arrow-up" :size="16" />
                    <span>{{ uploading ? t('attachments.uploading') : t('attachments.upload') }}</span>
                </UButton>
                <input ref="fileInput" type="file" multiple class="hidden" @change="onFileChange" />
            </div>
        </div>

        <UAlert color="error" variant="soft" v-if="displayError"
            ><template #description
                ><AppIcon name="alert-outline" :size="16" class="shrink-0" />
                <span class="min-w-0 flex-1">{{ displayError }}</span>
                <UButton color="primary" variant="soft" v-if="loadFailed" type="button" class="app-text-xxs ml-auto shrink-0 px-3 py-1" @click="load">
                    {{ t('common.retry') }}
                </UButton></template
            ></UAlert
        >
        <UAlert color="success" variant="soft" v-if="success"
            ><template #description
                ><AppIcon name="check-circle-outline" :size="16" /> <span>{{ success }}</span></template
            ></UAlert
        >

        <!-- 拖拽上传区 -->
        <div
            class="app-border-line app-bg-surface flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed p-8 text-center shadow-sm transition-colors"
            :class="dragActive ? 'app-border-brand app-bg-brand-soft' : ''"
            @dragover.prevent="dragActive = true"
            @dragleave.prevent="dragActive = false"
            @drop.prevent="onDrop"
        >
            <AppIcon name="cloud-upload-outline" :size="34" class="app-text-faint" />
            <p class="text-sm font-bold">{{ t('attachments.dropHint') }}</p>
            <p class="app-text-faint text-xs">{{ t('attachments.dropHintSub') }}</p>
        </div>

        <div class="flex flex-wrap items-center gap-2">
            <div class="relative flex-1 sm:max-w-xs">
                <AppIcon name="magnify" :size="15" class="app-text-faint pointer-events-none absolute top-1/2 left-3 -translate-y-1/2" />
                <UInput
                    size="sm"
                    v-model="keyword"
                    class="w-full"
                    :placeholder="t('attachments.searchPlaceholder')"
                    :aria-label="t('attachments.searchPlaceholder')"
                    :ui="{ base: 'pl-8 text-xs' }"
                />
            </div>
            <button
                v-for="c in categoryChips"
                :key="c.value"
                type="button"
                class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold transition-colors"
                :class="category === c.value ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft' : ''"
                :aria-pressed="category === c.value"
                @click="category = c.value"
            >
                {{ c.label }}
                <span v-if="c.value !== 'all' && categoryCounts.get(c.value)" class="ml-0.5 opacity-70">{{ categoryCounts.get(c.value) }}</span>
            </button>
            <span class="app-text-faint ml-auto text-xs">{{ summaryText }}</span>
        </div>

        <UCard :ui="{ body: 'p-0' }" v-if="stats.byCategory.length > 1" class="p-4">
            <p class="text-xs font-bold">{{ t('attachments.usageTitle') }}</p>
            <div class="mt-3 space-y-2">
                <div v-for="row in stats.byCategory" :key="row.category" class="flex items-center gap-3">
                    <span class="app-text-faint w-20 shrink-0 text-xs">{{ categoryLabel(row.category) }}</span>
                    <div class="app-bg-surface-3 h-1.5 flex-1 overflow-hidden rounded-full">
                        <div class="app-bg-brand h-full rounded-full" :style="{ width: usageWidth(row.bytes) }" />
                    </div>
                    <span class="app-text-faint w-24 shrink-0 text-right text-xs">{{ formatBytes(row.bytes) }} · {{ row.count }}</span>
                </div>
            </div>
        </UCard>

        <div v-if="loading" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <USkeleton v-for="i in 6" :key="i" class="h-28" />
        </div>

        <div v-else-if="attachments.length" class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div
                v-for="item in attachments"
                :key="item.id"
                class="app-border-line app-bg-surface flex flex-col gap-3 rounded-2xl border p-4 shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
            >
                <div class="flex items-start gap-3">
                    <button
                        type="button"
                        class="app-bg-surface-3 flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl"
                        :class="item.isImage && item.url ? 'cursor-zoom-in' : 'cursor-default'"
                        @click="item.isImage ? preview(item) : undefined"
                    >
                        <img v-if="item.isImage && item.url" :src="item.url" :alt="item.filename" class="h-full w-full object-cover" />
                        <AppIcon v-else :name="iconFor(item.mimeType)" :size="22" class="app-text-soft" />
                    </button>
                    <div class="min-w-0 flex-1">
                        <p class="truncate text-xs font-bold" :title="item.filename">{{ item.filename }}</p>
                        <p class="app-text-faint mt-1 text-xs">{{ formatBytes(item.size) }} · {{ categoryLabel(item.category) }}</p>
                        <p class="app-text-faint mt-0.5 text-xs">{{ formatDate(item.createdAt) }}</p>
                    </div>
                </div>
                <div class="app-border-line flex items-center gap-3 border-t pt-2 text-xs">
                    <a v-if="item.url" :href="item.url" target="_blank" rel="noopener" class="app-text-brand cursor-pointer font-semibold hover:underline">{{
                        t('common.viewDetail')
                    }}</a>
                    <button type="button" class="app-text-brand cursor-pointer font-semibold hover:underline" @click="download(item)">
                        {{ t('attachments.download') }}
                    </button>
                    <button type="button" class="app-text-brand cursor-pointer font-semibold hover:underline" @click="copyLink(item)">
                        {{ t('attachments.copyLink') }}
                    </button>
                    <button type="button" class="app-text-brand app-text-danger ml-auto cursor-pointer font-semibold hover:underline" @click="remove(item)">
                        {{ t('common.delete') }}
                    </button>
                </div>
            </div>
        </div>

        <!-- 列表加载失败时不渲染空态：「还没有文件」会把接口故障读成「确实没上传过东西」 -->
        <div v-else-if="!loadFailed" class="app-border-line app-bg-surface flex flex-col items-center gap-2 rounded-2xl border p-12 text-center shadow-sm">
            <AppIcon name="folder-multiple-outline" :size="34" class="app-text-faint" />
            <p class="text-sm font-bold">{{ t('attachments.empty') }}</p>
            <p class="app-text-faint text-xs">{{ t('attachments.emptyHint') }}</p>
        </div>

        <div v-if="totalPages > 1" class="flex items-center justify-center gap-2">
            <UButton
                color="neutral"
                variant="outline"
                type="button"
                class="px-3"
                :disabled="page <= 1"
                :aria-label="t('common.prevPage')"
                @click="goPage(page - 1)"
            >
                <AppIcon name="chevron-left" :size="16" />
            </UButton>
            <span class="text-xs">{{ page }} / {{ totalPages }}</span>
            <UButton
                color="neutral"
                variant="outline"
                type="button"
                class="px-3"
                :disabled="page >= totalPages"
                :aria-label="t('common.nextPage')"
                @click="goPage(page + 1)"
            >
                <AppIcon name="chevron-right" :size="16" />
            </UButton>
        </div>

        <!-- 图片预览 -->
        <UModal
            :open="!!previewUrl"
            :title="t('attachments.preview')"
            :ui="{ content: 'w-auto max-w-fit bg-transparent ring-0 shadow-none' }"
            @update:open="(value: boolean) => !value && (previewUrl = '')"
        >
            <template #body>
                <div class="max-h-[85vh] max-w-[90vw]">
                    <img :src="previewUrl" :alt="t('attachments.preview')" class="max-h-[85vh] max-w-[90vw] rounded-xl object-contain" />
                </div>
            </template>
        </UModal>
    </div>
</template>
