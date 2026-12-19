<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { useI18n } from 'vue-i18n';
import { fetchUpload } from '~/lib/upload';
const { confirmDialog } = useConfirm();

const { t } = useI18n();

interface KbItem {
    id: string;
    name: string;
    description: string;
    embeddingModel: string;
    providerName?: string | null;
    documentCount: number;
    chunkCount: number;
}
interface DocItem {
    id: string;
    title: string;
    chunkCount: number;
    status?: string;
    createdAt: string;
}
interface HitItem {
    score: number;
    content: string;
}

const kbs = ref<KbItem[]>([]);
const current = ref<KbItem | null>(null);
const docs = ref<DocItem[]>([]);
const message = ref('');
/** 列表级错误（与操作提示 message 分开，避免互相覆盖） */
const listError = ref('');
const loading = ref(true); // 首帧即加载态：数据要等挂载后的请求，初值 false 会让「暂无…」空态先闪一帧，SSR 首屏更是直接把空态发给用户
/** 右侧文档列表同理：open() 后要等 documents 请求返回，期间不能把「暂无文档」当空态显示 */
const docsLoading = ref(false);

const newKb = reactive({ name: '', description: '', embeddingModel: 'text-embedding-3-small' });
/** 新建知识库抽屉开关 */
const createOpen = ref(false);
const createError = ref('');
/** 编辑中的知识库（后端支持 PATCH，此前没有入口，写错名字只能删库重建） */
const editingKb = ref<KbItem | null>(null);
const editError = ref('');
const editForm = reactive({ name: '', description: '', embeddingModel: '' });
const docForm = reactive({ title: '', content: '' });
const searchQuery = ref('');
const searchHits = ref<HitItem[]>([]);
const uploading = ref(false);
/** 新建/编辑知识库的提交中标记：原本没有 disabled，双击会建出两条同名知识库 */
const creatingKb = ref(false);
const savingKb = ref(false);
const fileRef = ref<HTMLInputElement | null>(null);
const reindexing = ref(false);

interface ReindexStatusResponse {
    ok: boolean;
    status: string;
    jobId?: string | null;
    updated?: number;
    failed?: number;
    total?: number;
    lastError?: string | null;
    knowledgeBase?: { provider?: string };
}

function reindexDoneText(res: ReindexStatusResponse): string {
    return (
        t('adminForm.kbReindexDone', {
            updated: res.updated ?? 0,
            total: res.total ?? 0,
            failed: res.failed ?? 0,
            provider: res.knowledgeBase?.provider || '-',
        }) + (res.lastError ? t('adminForm.kbReindexReason', { reason: res.lastError.slice(0, 160) }) : '')
    );
}

/** 重建向量索引：服务端默认异步入队（202），前端轮询任务状态直到完成或失败 */
async function reindex(kb: KbItem) {
    if (reindexing.value) return;
    if (!(await confirmDialog(t('adminForm.kbReindexConfirm', { name: kb.name, chunks: kb.chunkCount })))) return;
    reindexing.value = true;
    message.value = t('adminForm.kbReindexing');
    try {
        let state = await $fetch<ReindexStatusResponse>(`/api/admin/knowledge-bases/${encodeURIComponent(kb.id)}/reindex`, { method: 'POST' });
        const deadline = Date.now() + 5 * 60 * 1000;
        while (state.jobId && (state.status === 'pending' || state.status === 'running') && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 2000));
            state = await $fetch<ReindexStatusResponse>(
                `/api/admin/knowledge-bases/${encodeURIComponent(kb.id)}/reindex?jobId=${encodeURIComponent(state.jobId)}`,
            );
        }
        if (state.status === 'failed') {
            message.value = extractApiError({ statusMessage: state.lastError || '' }, t('adminForm.kbReindexFailed'));
        } else if (state.status === 'pending' || state.status === 'running') {
            message.value = t('adminForm.kbReindexing');
        } else {
            message.value = reindexDoneText(state);
        }
    } catch (e) {
        message.value = extractApiError(e, t('adminForm.kbReindexFailed'));
    } finally {
        reindexing.value = false;
        await load();
    }
}

async function load() {
    loading.value = true;
    try {
        kbs.value = await $fetch<KbItem[]>('/api/admin/knowledge-bases');
        listError.value = '';
    } catch (e) {
        // 失败时清空并提示：否则表格走空态，会被读成「还没有知识库」
        kbs.value = [];
        listError.value = extractApiError(e, t('adminForm.loadFailed'));
    } finally {
        loading.value = false;
    }
}

onMounted(load);

/** 打开新建抽屉：清空上次输入与错误 */
function openCreateKb() {
    Object.assign(newKb, { name: '', description: '', embeddingModel: 'text-embedding-3-small' });
    createError.value = '';
    createOpen.value = true;
}

async function createKb() {
    if (creatingKb.value) return;
    createError.value = '';
    if (!newKb.name.trim()) {
        createError.value = t('adminForm.requiredName');
        return;
    }
    creatingKb.value = true;
    try {
        await $fetch('/api/admin/knowledge-bases', { method: 'POST', body: { ...newKb } });
        Object.assign(newKb, { name: '', description: '', embeddingModel: 'text-embedding-3-small' });
        createOpen.value = false;
        await load();
    } catch (e) {
        createError.value = extractApiError(e, t('adminForm.saveFailed'));
    } finally {
        creatingKb.value = false;
    }
}

/** 文档面板请求序号：快速切换知识库时，只允许最新一次的响应写入列表 */
let docsToken = 0;
/** 检索请求序号：与 docsToken 分开（否则会取消在途的文档加载），切换知识库时一并作废旧检索 */
let searchToken = 0;

async function open(kb: KbItem) {
    docsToken++;
    searchToken++;
    current.value = kb;
    searchHits.value = [];
    message.value = '';
    // 先清空：否则请求失败或返回慢时，界面上会挂着上一条知识库的文档
    docs.value = [];
    await reloadDocs(kb.id);
}

/**
 * 文档列表的唯一写入口。
 *
 * 「面板停在哪个知识库」由 current 与 docsToken 一起决定，而导入一条文档要等嵌入接口跑完
 * （服务端预算 300 秒），期间完全可以点开另一条知识库——open() 已把面板清空成「B 加载中」。
 * 少了这道比对时，A 的刷新响应会直接写进 B 的面板：标题是 B、列出来的是 A 的文档，
 * 于是「删除」按钮上的 id 与当前库完全对不上。
 */
let docPollTimer: ReturnType<typeof setTimeout> | null = null;

function stopDocPolling() {
    if (docPollTimer) {
        clearTimeout(docPollTimer);
        docPollTimer = null;
    }
}

async function reloadDocs(kbId: string) {
    stopDocPolling();
    const token = docsToken;
    docsLoading.value = true;
    try {
        const rows = await $fetch<DocItem[]>(`/api/admin/knowledge-bases/${encodeURIComponent(kbId)}/documents`);
        if (token !== docsToken || current.value?.id !== kbId) return;
        docs.value = rows;
        if (rows.some((d) => d.status === 'processing')) {
            docPollTimer = setTimeout(() => {
                if (current.value?.id === kbId && docsToken === token) {
                    void reloadDocs(kbId);
                }
            }, 3000);
        }
    } catch (e) {
        if (token !== docsToken || current.value?.id !== kbId) return;
        message.value = extractApiError(e, t('adminForm.loadFailed'));
    } finally {
        // 只有最新一次请求可以收尾：迟到的旧响应不能把新一轮的加载态提前掐掉
        if (token === docsToken) docsLoading.value = false;
    }
}

onBeforeUnmount(stopDocPolling);

/** 打开编辑：改名 / 描述 / embedding 模型（服务端 PATCH 已支持） */
function openEditKb(kb: KbItem) {
    editingKb.value = kb;
    Object.assign(editForm, { name: kb.name, description: kb.description, embeddingModel: kb.embeddingModel });
    editError.value = '';
}

async function saveKb() {
    if (!editingKb.value || savingKb.value) return;
    if (!editForm.name.trim()) {
        editError.value = t('adminForm.requiredName');
        return;
    }
    editError.value = '';
    savingKb.value = true;
    try {
        const updated = await $fetch<KbItem>(`/api/admin/knowledge-bases/${encodeURIComponent(editingKb.value.id)}`, {
            method: 'PATCH',
            body: { name: editForm.name, description: editForm.description, embeddingModel: editForm.embeddingModel },
        });
        // 同步当前面板标题，避免改名后仍显示旧名
        if (current.value?.id === updated.id) current.value = { ...current.value, ...updated };
        editingKb.value = null;
        await load();
    } catch (e) {
        editError.value = extractApiError(e, t('adminForm.saveFailed'));
    } finally {
        savingKb.value = false;
    }
}

async function removeKb(id: string) {
    if (!(await confirmDialog(t('adminForm.kbDeleteConfirm')))) return;
    message.value = '';
    try {
        await $fetch(`/api/admin/knowledge-bases/${encodeURIComponent(id)}`, { method: 'DELETE' });
        if (current.value?.id === id) {
            current.value = null;
            docs.value = [];
        }
        await load();
    } catch (e) {
        message.value = extractApiError(e, t('adminForm.deleteFailed'));
    }
}

async function addDoc() {
    if (uploading.value) return;
    if (!current.value) return;
    const kbId = current.value.id;
    const file = fileRef.value?.files?.[0];
    uploading.value = true;
    message.value = '';
    try {
        let created: { status?: string } | undefined;
        if (file) {
            const form = new FormData();
            form.append('file', file);
            if (docForm.title) form.append('title', docForm.title);
            // 小文档是同步向量化的：默认 30 秒的超时可能在服务端还在嵌入时就先判失败，按文件大小放宽
            created = await fetchUpload<{ status?: string }>(
                `/api/admin/knowledge-bases/${encodeURIComponent(kbId)}/documents`,
                form,
                file.size,
                t('attachments.uploadTimeout'),
            );
        } else {
            if (!docForm.content.trim()) {
                message.value = t('adminForm.kbDocNeedContent');
                return;
            }
            created = await $fetch<{ status?: string }>(`/api/admin/knowledge-bases/${encodeURIComponent(kbId)}/documents`, {
                method: 'POST',
                body: { title: docForm.title || undefined, content: docForm.content },
            });
        }
        message.value = created?.status === 'processing' ? t('adminForm.kbDocQueued') : t('adminForm.kbDocImported');
        docForm.title = '';
        docForm.content = '';
        if (fileRef.value) fileRef.value.value = '';
        await reloadDocs(kbId);
        await load();
    } catch (error) {
        message.value = extractApiError(error, t('adminForm.kbDocImportFailed'));
    } finally {
        uploading.value = false;
    }
}

async function removeDoc(id: string) {
    if (!current.value || !(await confirmDialog(t('adminForm.kbDocDeleteConfirm')))) return;
    const kbId = current.value.id;
    try {
        await $fetch(`/api/admin/knowledge-bases/${encodeURIComponent(kbId)}/documents/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await reloadDocs(kbId);
        await load();
    } catch (e) {
        message.value = extractApiError(e, t('adminForm.deleteFailed'));
    }
}

async function search() {
    if (!current.value || !searchQuery.value.trim()) return;
    const token = ++searchToken;
    message.value = '';
    // 先清空旧命中：慢响应期间界面不挂着上一次（可能是别的知识库/关键词）的结果
    searchHits.value = [];
    try {
        const res = await $fetch<{ hits: HitItem[] }>(`/api/admin/knowledge-bases/${encodeURIComponent(current.value.id)}/search`, {
            query: { q: searchQuery.value },
        });
        if (token !== searchToken) return;
        searchHits.value = res.hits;
    } catch (e) {
        if (token !== searchToken) return;
        message.value = extractApiError(e, t('adminForm.operationFailed'));
    }
}
</script>

<template>
    <div class="flex flex-col gap-6 lg:flex-row">
        <div class="w-full lg:w-1/2">
            <div class="mb-5 flex flex-wrap items-end justify-between gap-3">
                <div>
                    <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('adminForm.kbTitle') }}</h1>
                    <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.kbSubtitle') }}</p>
                </div>
                <div class="flex flex-wrap items-center gap-2">
                    <UButton color="primary" variant="solid" @click="openCreateKb">{{ t('adminForm.kbCreate') }}</UButton>
                </div>
            </div>

            <UAlert color="error" variant="soft" v-if="listError" class="mb-4"
                ><template #description
                    >{{ listError }} <button type="button" class="ml-2 underline hover:no-underline" @click="load">{{ t('common.retry') }}</button></template
                ></UAlert
            >

            <div class="app-border-line app-bg-surface w-full overflow-x-auto rounded-xl border">
                <table
                    class="[&_thead]:app-bg-surface-2 [&_thead]:text-xxs [&_thead]:app-text-muted [&_tbody_tr+tr]:app-border-line [&_tbody_tr:hover]:app-bg-surface-2 w-full border-collapse text-xs [&_tbody_tr+tr]:border-t [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap [&_thead]:font-bold"
                >
                    <thead>
                        <tr>
                            <th>{{ t('adminForm.kbColName') }}</th>
                            <th>{{ t('adminForm.kbColCounts') }}</th>
                            <th class="text-right">{{ t('adminForm.actions') }}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="kb in kbs" :key="kb.id">
                            <td class="max-w-[22rem] overflow-hidden text-ellipsis whitespace-nowrap">
                                <p class="app-text-strong font-medium">{{ kb.name }}</p>
                                <p class="app-text-faint mt-0.5 text-xs">
                                    {{ kb.description }} · {{ kb.providerName || t('adminForm.defaultProvider') }} /
                                    <span class="font-mono">{{ kb.embeddingModel }}</span>
                                </p>
                            </td>
                            <td class="app-text-muted tabular-nums">{{ kb.documentCount }} / {{ kb.chunkCount }}</td>
                            <td>
                                <div class="flex items-center justify-end gap-1">
                                    <UButton color="neutral" variant="outline" size="sm" @click="open(kb)">{{ t('adminForm.kbManage') }}</UButton>
                                    <UButton color="neutral" variant="ghost" size="sm" @click="openEditKb(kb)">{{ t('adminForm.edit') }}</UButton>
                                    <UButton color="neutral" variant="ghost" size="sm" :disabled="reindexing" @click="reindex(kb)">
                                        {{ t('adminForm.kbReindex') }}
                                    </UButton>
                                    <UButton color="error" variant="soft" size="sm" @click="removeKb(kb.id)">{{ t('adminForm.delete') }}</UButton>
                                </div>
                            </td>
                        </tr>
                        <tr v-if="loading">
                            <td colspan="3">
                                <div class="space-y-2">
                                    <USkeleton v-for="i in 3" :key="i" class="h-8 rounded-xl" />
                                </div>
                            </td>
                        </tr>
                        <tr v-else-if="!kbs.length">
                            <td colspan="3" class="whitespace-normal">
                                <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                    <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">📚</span>
                                    <p class="app-text-strong text-sm font-bold">{{ t('adminForm.kbEmpty') }}</p>
                                    <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('adminForm.kbCreate') }}</p>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </div>

        <div v-if="current" class="w-full space-y-4 lg:w-1/2">
            <UCard :ui="{ body: 'p-0' }" class="p-6">
                <div class="mb-3 flex items-center justify-between gap-3">
                    <h2 class="app-text-strong truncate font-bold">{{ current.name }} · {{ t('adminForm.kbDocs') }}</h2>
                    <button type="button" class="app-hover-text-strong app-text-faint text-sm" @click="current = null">{{ t('adminForm.kbClose') }}</button>
                </div>
                <div class="space-y-2">
                    <UInput
                        size="sm"
                        :aria-label="t('adminForm.kbDocTitlePlaceholder')"
                        v-model="docForm.title"
                        :placeholder="t('adminForm.kbDocTitlePlaceholder')"
                    />
                    <input
                        ref="fileRef"
                        :aria-label="t('adminForm.kbDocFileLabel')"
                        type="file"
                        accept=".txt,.md,.markdown,.csv,.tsv,.json,.html,.htm,.docx,.pdf"
                        class="app-text-muted block w-full text-xs"
                    />
                    <UTextarea
                        size="sm"
                        :aria-label="t('adminForm.kbDocContentLabel')"
                        v-model="docForm.content"
                        :rows="4"
                        :placeholder="t('adminForm.kbDocContentPlaceholder')"
                    />
                    <UButton color="primary" variant="solid" :disabled="uploading" @click="addDoc">
                        {{ uploading ? t('adminForm.kbDocImporting') : t('adminForm.kbDocImport') }}
                    </UButton>
                    <p v-if="message" class="app-text-muted text-xs">{{ message }}</p>
                </div>
                <ul class="mt-4 space-y-1">
                    <li
                        v-for="d in docs"
                        :key="d.id"
                        class="app-border-line app-bg-surface flex items-center justify-between gap-3 rounded-xl border px-3 py-2"
                    >
                        <span class="app-text-strong min-w-0 truncate">{{ d.title }}</span>
                        <UBadge
                            color="neutral"
                            variant="soft"
                            size="sm"
                            class="shrink-0 rounded-full"
                            :class="
                                d.status === 'processing'
                                    ? 'app-bg-warning-soft app-text-warning'
                                    : d.status === 'failed'
                                      ? 'app-bg-danger-soft app-text-danger'
                                      : 'app-bg-success-soft app-text-success'
                            "
                        >
                            {{
                                d.status === 'processing'
                                    ? t('adminForm.kbDocStatusProcessing')
                                    : d.status === 'failed'
                                      ? t('adminForm.kbDocStatusFailed')
                                      : t('adminForm.kbDocStatusReady')
                            }}
                        </UBadge>
                        <UBadge color="neutral" variant="soft" size="xs" class="shrink-0 rounded-full tabular-nums">{{
                            t('adminForm.kbDocChunks', { n: d.chunkCount })
                        }}</UBadge>
                        <UButton color="error" variant="soft" size="sm" class="shrink-0" @click="removeDoc(d.id)">{{ t('adminForm.delete') }}</UButton>
                    </li>
                    <li v-if="docsLoading">
                        <div class="space-y-2">
                            <USkeleton v-for="i in 3" :key="i" class="h-8 rounded-xl" />
                        </div>
                    </li>
                    <li v-else-if="!docs.length" class="app-text-faint py-4 text-center text-sm">{{ t('adminForm.kbDocEmpty') }}</li>
                </ul>
            </UCard>

            <UCard :ui="{ body: 'p-0' }" class="p-6">
                <h3 class="app-text-strong mb-2 text-sm font-bold">{{ t('adminForm.kbSearchTitle') }}</h3>
                <div class="flex gap-2">
                    <UInput
                        size="sm"
                        v-model="searchQuery"
                        :placeholder="t('adminForm.kbSearchPlaceholder')"
                        :aria-label="t('adminForm.kbSearchTitle')"
                        class="flex-1"
                        @keyup.enter="search"
                    />
                    <UButton color="neutral" variant="outline" class="shrink-0" @click="search">{{ t('adminForm.kbSearchRun') }}</UButton>
                </div>
                <div class="mt-3 max-h-64 space-y-2 overflow-y-auto">
                    <div v-for="(hit, i) in searchHits" :key="i" class="app-border-line app-bg-surface-2 rounded-xl border p-3">
                        <p class="app-text-muted mb-1 text-xs font-semibold tabular-nums">
                            {{ t('adminForm.kbSearchScore', { score: hit.score.toFixed(3) }) }}
                        </p>
                        <p class="app-text-soft text-xs whitespace-pre-wrap">{{ hit.content }}</p>
                    </div>
                    <p v-if="searchQuery && !searchHits.length" class="app-text-faint text-center text-sm">{{ t('adminForm.kbSearchEmpty') }}</p>
                </div>
            </UCard>
        </div>

        <!-- 新建知识库：名称/描述/embedding 模型 -->
        <AdminDrawer :open="createOpen" :title="t('adminForm.kbCreate')" @close="createOpen = false">
            <div class="space-y-3">
                <UInput size="sm" :aria-label="t('adminForm.kbNamePlaceholder')" v-model="newKb.name" :placeholder="t('adminForm.kbNamePlaceholder')" />
                <UInput size="sm" :aria-label="t('adminForm.description')" v-model="newKb.description" :placeholder="t('adminForm.description')" />
                <UInput
                    size="sm"
                    :ui="{ base: 'font-mono text-xs' }"
                    :aria-label="t('adminForm.kbEmbeddingModel')"
                    v-model="newKb.embeddingModel"
                    :placeholder="t('adminForm.kbEmbeddingModel')"
                    class="w-full"
                />
                <p v-if="createError" class="app-text-danger">{{ createError }}</p>
            </div>
            <template #footer>
                <UButton color="neutral" variant="ghost" :disabled="creatingKb" @click="createOpen = false">{{ t('adminForm.cancel') }}</UButton>
                <UButton color="primary" variant="solid" :disabled="creatingKb" @click="createKb">{{ t('adminForm.save') }}</UButton>
            </template>
        </AdminDrawer>

        <!-- 编辑知识库：改名/描述/embedding 模型（此前只能删库重建） -->
        <AdminDrawer :open="Boolean(editingKb)" :title="t('adminForm.kbEditTitle')" @close="editingKb = null">
            <div class="space-y-3">
                <UInput size="sm" :aria-label="t('adminForm.kbNamePlaceholder')" v-model="editForm.name" :placeholder="t('adminForm.kbNamePlaceholder')" />
                <UInput size="sm" :aria-label="t('adminForm.description')" v-model="editForm.description" :placeholder="t('adminForm.description')" />
                <UInput
                    size="sm"
                    :ui="{ base: 'font-mono text-xs' }"
                    :aria-label="t('adminForm.kbEmbeddingModel')"
                    v-model="editForm.embeddingModel"
                    :placeholder="t('adminForm.kbEmbeddingModel')"
                    class="w-full"
                />
                <p v-if="editError" class="app-text-danger">{{ editError }}</p>
            </div>
            <template #footer>
                <UButton color="neutral" variant="ghost" :disabled="savingKb" @click="editingKb = null">{{ t('adminForm.cancel') }}</UButton>
                <UButton color="primary" variant="solid" :disabled="savingKb" @click="saveKb">{{ t('adminForm.save') }}</UButton>
            </template>
        </AdminDrawer>
    </div>
</template>
