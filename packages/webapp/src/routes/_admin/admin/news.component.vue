<script setup lang="ts">
import { extractApiError, formatDate } from '@commons/contract';
import { useI18n } from 'vue-i18n';
const { confirmDialog } = useConfirm();

interface NewsRow {
    id: string;
    title: string;
    summary: string;
    content: string;
    coverImage: string;
    category: string;
    tags: string[];
    status: string;
    pinned: boolean;
    viewCount: number;
    publishedAt: string | null;
    createdAt: string;
}

const { t } = useI18n();

const items = ref<NewsRow[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 10;
const loading = ref(true); // 首帧即加载态：数据要等挂载后的请求，初值 false 会让「暂无…」空态先闪一帧，SSR 首屏更是直接把空态发给用户
const error = ref('');
const { success, flashSuccess } = useFlashSuccess();
const keyword = ref('');
const status = ref('all');
const saving = ref(false);
/** 编辑时正文按需拉取（列表接口不返回 content） */
const loadingContent = ref(false);
/** 正文拉取失败：此时 form.content 仍是空串，必须禁止保存，否则会把原文整段覆盖丢失 */
const contentFailed = ref(false);

const emptyForm = () => ({
    title: '',
    summary: '',
    content: '',
    coverImage: '',
    category: 'general',
    tagsText: '',
    status: 'draft',
    pinned: false,
    publishedAt: '',
});

const editing = ref<Partial<NewsRow> | null>(null);
const form = reactive(emptyForm());

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));

/** 翻页、筛选与搜索防抖共用 load()，旧请求后回会把上一个条件的结果写回来 */
let loadSeq = 0;

async function load() {
    const seq = ++loadSeq;
    loading.value = true;
    error.value = '';
    try {
        const res = await $fetch<{ items: NewsRow[]; total: number }>('/api/admin/news', {
            query: { page: page.value, pageSize, status: status.value === 'all' ? undefined : status.value, keyword: keyword.value || undefined },
        });
        if (seq !== loadSeq) return;
        items.value = res.items;
        total.value = res.total;
    } catch (e) {
        if (seq !== loadSeq) return;
        // 失败时清空旧数据：否则错误提示之外还会残留上一批列表，被误读为当前筛选结果
        items.value = [];
        total.value = 0;
        error.value = extractApiError(e, t('common.loadFailed'));
    } finally {
        if (seq === loadSeq) loading.value = false;
    }
}

onMounted(load);

/** 搜索防抖；卸载时清理，避免组件销毁后仍触发请求 */
let timer: ReturnType<typeof setTimeout> | null = null;
watch(keyword, () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
        page.value = 1;
        void load();
    }, 300);
});
onBeforeUnmount(() => {
    if (timer) clearTimeout(timer);
});

watch(status, () => {
    page.value = 1;
    void load();
});

function openCreate() {
    editing.value = {};
    Object.assign(form, emptyForm());
    contentFailed.value = false;
    error.value = '';
}

/**
 * 打开编辑：列表接口不返回正文（避免列表页传输大量 Markdown），
 * 因此这里按 id 拉一次详情再回填。
 * 此前直接读 row.content（undefined）会让正文框显示为空，
 * 管理员一保存就把原文整段覆盖掉——这是会丢数据的缺陷。
 * 拉取失败同样不能保存：见 contentFailed。
 */
function openEdit(row: NewsRow) {
    editing.value = row;
    Object.assign(form, {
        title: row.title,
        summary: row.summary,
        content: '',
        coverImage: row.coverImage,
        category: row.category,
        tagsText: (row.tags ?? []).join(', '),
        status: row.status,
        pinned: row.pinned,
        publishedAt: row.publishedAt ? String(row.publishedAt).slice(0, 10) : '',
    });
    error.value = '';
    void fetchContent(row);
}

/** 按 id 拉正文回填；仅当用户仍停留在同一条记录时才写入，避免快速切换时串内容 */
async function fetchContent(row: NewsRow) {
    loadingContent.value = true;
    contentFailed.value = false;
    try {
        const detail = await $fetch<{ content?: string }>(`/api/admin/news/${encodeURIComponent(row.id)}`);
        if (editing.value?.id === row.id) form.content = detail.content ?? '';
    } catch (e) {
        if (editing.value?.id === row.id) contentFailed.value = true;
        error.value = extractApiError(e, t('common.loadFailed'));
    } finally {
        loadingContent.value = false;
    }
}

function retryContent() {
    const row = editing.value;
    if (row?.id) void fetchContent(row as NewsRow);
}

async function save() {
    if (saving.value) return;
    if (!form.title.trim()) {
        error.value = t('adminForm.newsErrTitleRequired');
        return;
    }
    // 正文仍在拉取时禁止保存：此时 form.content 还是空串，直接 PATCH 会把原文整段覆盖丢失。
    if (loadingContent.value) {
        error.value = t('adminForm.loadingContent');
        return;
    }
    if (contentFailed.value) {
        error.value = t('adminForm.contentLoadFailed');
        return;
    }
    saving.value = true;
    error.value = '';
    try {
        const body = {
            title: form.title,
            summary: form.summary,
            content: form.content,
            coverImage: form.coverImage,
            category: form.category,
            tags: form.tagsText
                .split(/[,，]/)
                .map((v) => v.trim())
                .filter(Boolean),
            status: form.status,
            pinned: form.pinned,
            ...(form.publishedAt ? { publishedAt: new Date(form.publishedAt).toISOString() } : {}),
        };
        if (editing.value?.id) {
            await $fetch(`/api/admin/news/${encodeURIComponent(editing.value.id)}`, { method: 'PATCH', body });
        } else {
            await $fetch('/api/admin/news', { method: 'POST', body });
        }
        flashSuccess(t('common.saved'));
        editing.value = null;
        await load();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    } finally {
        saving.value = false;
    }
}

async function toggleStatus(row: NewsRow) {
    try {
        await $fetch(`/api/admin/news/${encodeURIComponent(row.id)}`, {
            method: 'PATCH',
            body: { status: row.status === 'published' ? 'draft' : 'published' },
        });
        await load();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

async function togglePin(row: NewsRow) {
    try {
        await $fetch(`/api/admin/news/${encodeURIComponent(row.id)}`, { method: 'PATCH', body: { pinned: !row.pinned } });
        await load();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

async function remove(row: NewsRow) {
    if (!(await confirmDialog(t('adminForm.newsDeleteConfirm', { title: row.title })))) return;
    try {
        await $fetch(`/api/admin/news/${encodeURIComponent(row.id)}`, { method: 'DELETE' });
        flashSuccess(t('common.deleted'));
        await load();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

function goPage(next: number) {
    if (next < 1 || next > totalPages.value) return;
    page.value = next;
    void load();
}
</script>

<template>
    <div class="space-y-6">
        <div class="mb-0 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('nav.news') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('news.subtitle') }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <UButton color="primary" variant="solid" @click="openCreate">{{ t('admin.addRecord') }}</UButton>
            </div>
        </div>

        <UAlert color="error" variant="soft" v-if="error"
            ><template #description>{{ error }}</template></UAlert
        >
        <UAlert color="success" variant="soft" v-if="success"
            ><template #description>{{ success }}</template></UAlert
        >

        <!-- 编辑表单（右侧抽屉） -->
        <AdminDrawer :open="editing !== null" :title="editing?.id ? t('common.edit') : t('admin.addRecord')" width-class="sm:max-w-2xl" @close="editing = null">
            <div class="space-y-3">
                <div class="grid gap-3 sm:grid-cols-2">
                    <UInput
                        size="sm"
                        :aria-label="t('adminForm.newsTitlePlaceholder')"
                        v-model="form.title"
                        :placeholder="t('adminForm.newsTitlePlaceholder')"
                        class="w-full sm:col-span-2"
                    />
                    <UInput
                        size="sm"
                        :aria-label="t('adminForm.newsCategoryPlaceholder')"
                        v-model="form.category"
                        :placeholder="t('adminForm.newsCategoryPlaceholder')"
                    />
                    <UInput
                        size="sm"
                        :aria-label="t('adminForm.newsTagsPlaceholder')"
                        v-model="form.tagsText"
                        :placeholder="t('adminForm.newsTagsPlaceholder')"
                    />
                    <!-- 封面：可从附件选择或直接上传，避免手填会过期的预签名地址 -->
                    <div class="sm:col-span-2">
                        <ImagePicker v-model="form.coverImage" :placeholder="t('adminForm.coverImagePlaceholder')" />
                    </div>
                    <UTextarea
                        size="sm"
                        :aria-label="t('adminForm.newsSummaryPlaceholder')"
                        v-model="form.summary"
                        :rows="2"
                        :placeholder="t('adminForm.newsSummaryPlaceholder')"
                        class="w-full sm:col-span-2"
                    />
                    <div class="sm:col-span-2">
                        <UTextarea
                            size="sm"
                            :ui="{ base: 'font-mono text-xs' }"
                            :aria-label="t('adminForm.newsContentPlaceholder')"
                            v-model="form.content"
                            :rows="10"
                            :placeholder="loadingContent ? t('adminForm.loadingContent') : t('adminForm.newsContentPlaceholder')"
                            :disabled="loadingContent || contentFailed"
                            class="w-full"
                        />
                        <p v-if="loadingContent" class="app-text-faint mt-1 text-xs">{{ t('adminForm.loadingContent') }}</p>
                        <p v-else-if="contentFailed" class="app-text-danger mt-1 text-xs">
                            {{ t('adminForm.contentLoadFailed') }}
                            <button type="button" class="underline hover:no-underline" @click="retryContent">{{ t('common.retry') }}</button>
                        </p>
                    </div>
                </div>
                <div class="flex flex-wrap items-center gap-3">
                    <select
                        v-model="form.status"
                        :aria-label="t('common.status')"
                        class="app-border-line app-bg-surface app-text-strong w-auto rounded-md border px-3 py-2 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                    >
                        <option value="draft">{{ t('adminForm.statusDraft') }}</option>
                        <option value="published">{{ t('adminForm.statusPublished') }}</option>
                    </select>
                    <UInput size="sm" v-model="form.publishedAt" type="date" :aria-label="t('news.publishedAt')" class="w-auto" />
                    <label class="app-text-soft flex items-center gap-2 text-sm">
                        <input v-model="form.pinned" type="checkbox" class="size-4 cursor-pointer accent-[var(--app-primary-color)]" />
                        <span>{{ t('adminForm.pin') }}</span>
                    </label>
                </div>
            </div>
            <template #footer>
                <UButton color="neutral" variant="ghost" @click="editing = null">{{ t('common.cancel') }}</UButton>
                <UButton color="primary" variant="solid" :disabled="saving || loadingContent || contentFailed" @click="save">
                    {{ t('common.save') }}
                </UButton>
            </template>
        </AdminDrawer>

        <!-- 列表 -->
        <UCard :ui="{ body: 'p-0' }" class="p-6">
            <div class="mb-4 flex flex-wrap items-center gap-3">
                <UInput size="sm" v-model="keyword" :placeholder="t('common.search')" :aria-label="t('common.search')" class="w-48" :ui="{ base: 'text-xs' }" />
                <select
                    v-model="status"
                    :aria-label="t('common.status')"
                    class="app-border-line app-bg-surface app-text-strong w-auto rounded-md border px-3 py-1.5 text-xs transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                >
                    <option value="all">{{ t('common.all') }}</option>
                    <option value="draft">{{ t('adminForm.statusDraft') }}</option>
                    <option value="published">{{ t('adminForm.statusPublished') }}</option>
                </select>
                <span class="app-text-faint text-xs">{{ t('common.total') }} {{ total }}</span>
            </div>

            <div v-if="loading" class="space-y-2">
                <USkeleton v-for="i in 3" :key="i" class="h-16 rounded-xl" />
            </div>

            <div v-else class="overflow-x-auto">
                <table
                    class="[&_thead]:app-bg-surface-2 [&_thead]:text-xxs [&_thead]:app-text-muted [&_tbody_tr+tr]:app-border-line [&_tbody_tr:hover]:app-bg-surface-2 w-full border-collapse text-xs [&_tbody_tr+tr]:border-t [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap [&_thead]:font-bold"
                >
                    <thead>
                        <tr>
                            <th>{{ t('adminForm.colTitle') }}</th>
                            <th>{{ t('adminForm.colCategory') }}</th>
                            <th>{{ t('common.status') }}</th>
                            <th>{{ t('adminForm.colReads') }}</th>
                            <th>{{ t('adminForm.colPublishedAt') }}</th>
                            <th class="text-right">{{ t('common.actions') }}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="row in items" :key="row.id">
                            <td class="max-w-[22rem] overflow-hidden text-ellipsis whitespace-nowrap">
                                <div class="flex items-center gap-2">
                                    <span v-if="row.pinned" aria-hidden="true">📌</span>
                                    <div class="min-w-0">
                                        <p class="app-text-strong font-medium">{{ row.title }}</p>
                                        <p class="app-text-faint text-xs">{{ row.summary }}</p>
                                    </div>
                                </div>
                            </td>
                            <td class="app-text-muted text-xs">{{ row.category }}</td>
                            <td>
                                <button
                                    :class="row.status === 'published' ? 'app-bg-success-soft app-text-success' : 'app-bg-surface-3 app-text-muted'"
                                    class="text-xxs inline-flex items-center gap-1 rounded-full px-2 py-0.5 leading-normal font-bold"
                                    @click="toggleStatus(row)"
                                >
                                    {{ row.status === 'published' ? t('adminForm.statusPublished') : t('adminForm.statusDraft') }}
                                </button>
                            </td>
                            <td class="app-text-muted text-xs tabular-nums">{{ row.viewCount }}</td>
                            <td class="app-text-faint text-xs">{{ formatDate(row.publishedAt || row.createdAt) }}</td>
                            <td>
                                <div class="flex items-center justify-end gap-1">
                                    <UButton color="neutral" variant="ghost" size="sm" @click="togglePin(row)">
                                        {{ row.pinned ? t('adminForm.unpin') : t('adminForm.pin') }}
                                    </UButton>
                                    <UButton color="neutral" variant="ghost" size="sm" @click="openEdit(row)">{{ t('common.edit') }}</UButton>
                                    <UButton color="error" variant="soft" size="sm" @click="remove(row)">{{ t('common.delete') }}</UButton>
                                </div>
                            </td>
                        </tr>
                        <tr v-if="!items.length">
                            <td colspan="6" class="whitespace-normal">
                                <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                    <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">📰</span>
                                    <p class="app-text-strong text-sm font-bold">{{ t('admin.tableEmpty') }}</p>
                                    <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('admin.addRecord') }}</p>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <div v-if="totalPages > 1" class="mt-4 flex items-center justify-end gap-2 text-xs">
                <UButton color="neutral" variant="outline" size="sm" :disabled="page <= 1" @click="goPage(page - 1)">{{ t('admin.prevPage') }}</UButton>
                <span class="app-text-muted tabular-nums">{{ page }} / {{ totalPages }}</span>
                <UButton color="neutral" variant="outline" size="sm" :disabled="page >= totalPages" @click="goPage(page + 1)">{{
                    t('admin.nextPage')
                }}</UButton>
            </div>
        </UCard>
    </div>
</template>
