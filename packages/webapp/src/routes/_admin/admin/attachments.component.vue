<script setup lang="ts">
import { extractApiError, formatBytes } from '@commons/contract';
import { useI18n } from 'vue-i18n';
const { confirmDialog } = useConfirm();

const { t } = useI18n();

interface AdminAttachmentRow {
    id: string;
    filename: string;
    mimeType: string;
    size: number;
    category: string;
    createdAt: string;
    userName: string;
    userEmail: string;
    storageName: string;
    objectKey: string;
}

const att = ref<AdminAttachmentRow[]>([]);
const attTotal = ref(0);
const attBytes = ref(0);
const attKeyword = ref('');
const attPage = ref(1);
const attPageSize = 10;
const loading = ref(true); // 首帧即加载态：数据要等挂载后的请求，初值 false 会让「暂无…」空态先闪一帧，SSR 首屏更是直接把空态发给用户
const error = ref('');
const { success, flashSuccess } = useFlashSuccess();

/** 翻页与搜索防抖共用同一请求，旧请求后回会把上一个条件的结果写回来 */
let loadSeq = 0;

async function loadAttachments() {
    const seq = ++loadSeq;
    loading.value = true;
    error.value = '';
    try {
        const res = await $fetch<{ items: AdminAttachmentRow[]; total: number; totalBytes: number }>('/api/admin/attachments', {
            query: { page: attPage.value, pageSize: attPageSize, keyword: attKeyword.value || undefined },
        });
        if (seq !== loadSeq) return;
        att.value = res.items;
        attTotal.value = res.total;
        attBytes.value = res.totalBytes;
    } catch (e) {
        if (seq !== loadSeq) return;
        att.value = [];
        attTotal.value = 0;
        attBytes.value = 0;
        error.value = extractApiError(e, t('common.loadFailed'));
    } finally {
        if (seq === loadSeq) loading.value = false;
    }
}

onMounted(loadAttachments);

/** 附件搜索防抖；卸载时清理，避免组件销毁后仍触发请求 */
let attTimer: ReturnType<typeof setTimeout> | null = null;
watch(attKeyword, () => {
    if (attTimer) clearTimeout(attTimer);
    attTimer = setTimeout(() => {
        attPage.value = 1;
        loadAttachments();
    }, 300);
});

onBeforeUnmount(() => {
    if (attTimer) clearTimeout(attTimer);
});

async function removeAttachment(row: AdminAttachmentRow) {
    if (!(await confirmDialog(t('storage.attDeleteConfirm', { name: row.filename })))) return;
    error.value = '';
    try {
        const res = await $fetch<{ storageDeleted: boolean; storageError?: string }>(`/api/admin/attachments/${encodeURIComponent(row.id)}`, {
            method: 'DELETE',
        });
        // storageError 可能为空：仅在确有错误时拼接，避免出现「存储清理失败：undefined」
        if (res.storageDeleted) {
            flashSuccess(t('common.deleted'));
        } else {
            flashSuccess(`${t('common.deleted')}（${t('storage.attDeletePartial')}${res.storageError || t('common.none')}）`);
        }
        await loadAttachments();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

async function copyKey(key: string) {
    try {
        await navigator.clipboard.writeText(key);
        flashSuccess(t('common.copied'));
    } catch {
        // 剪贴板不可用时静默忽略
    }
}

function goPage(next: number) {
    attPage.value = next;
    loadAttachments();
}
</script>

<template>
    <div class="space-y-6">
        <div class="mb-0 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('storage.attTitle') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('storage.attSubtitle') }}</p>
            </div>
        </div>

        <UAlert color="error" variant="soft" v-if="error"
            ><template #description
                >{{ error }} <button type="button" class="ml-2 underline hover:no-underline" @click="loadAttachments">{{ t('common.retry') }}</button></template
            ></UAlert
        >
        <UAlert color="success" variant="soft" v-if="success"
            ><template #description>{{ success }}</template></UAlert
        >

        <UCard :ui="{ body: 'p-0' }" class="p-6">
            <div class="flex flex-wrap items-center justify-between gap-3">
                <div class="app-text-muted flex items-center gap-4 text-xs">
                    <span
                        >{{ t('storage.attTotal') }}: <b class="app-text-strong font-medium tabular-nums">{{ attTotal }}</b></span
                    >
                    <span
                        >{{ t('storage.attBytes') }}: <b class="app-text-strong font-medium tabular-nums">{{ formatBytes(attBytes) }}</b></span
                    >
                </div>
                <UInput
                    size="sm"
                    v-model="attKeyword"
                    :placeholder="t('attachments.searchPlaceholder')"
                    :aria-label="t('attachments.searchPlaceholder')"
                    class="w-56"
                    :ui="{ base: 'text-xs' }"
                />
            </div>

            <div v-if="loading" class="mt-4 space-y-2">
                <USkeleton v-for="i in 3" :key="i" class="h-12 rounded-xl" />
            </div>

            <div v-else class="mt-4 overflow-x-auto">
                <table
                    class="[&_thead]:app-bg-surface-2 [&_thead]:text-xxs [&_thead]:app-text-muted [&_tbody_tr+tr]:app-border-line [&_tbody_tr:hover]:app-bg-surface-2 w-full border-collapse text-xs [&_tbody_tr+tr]:border-t [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap [&_thead]:font-bold"
                >
                    <thead>
                        <tr>
                            <th>{{ t('adminForm.colFile') }}</th>
                            <th>{{ t('storage.attUploader') }}</th>
                            <th>{{ t('storage.attStorage') }}</th>
                            <th>{{ t('storage.attObjectKey') }}</th>
                            <th class="text-right">{{ t('common.actions') }}</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr v-for="row in att" :key="row.id">
                            <td class="max-w-[22rem] overflow-hidden text-ellipsis whitespace-nowrap">
                                <p class="app-text-strong font-medium" :title="row.filename">{{ row.filename }}</p>
                                <p class="app-text-faint text-xs">{{ formatBytes(row.size) }} · {{ row.mimeType }}</p>
                            </td>
                            <td class="app-text-soft text-xs">
                                <p class="font-medium">{{ row.userName }}</p>
                                <p class="app-text-faint text-xs">{{ row.userEmail }}</p>
                            </td>
                            <td class="app-text-muted text-xs">{{ row.storageName }}</td>
                            <td>
                                <button
                                    class="app-text-faint app-hover-text-brand max-w-[16rem] truncate font-mono text-xs"
                                    :title="row.objectKey"
                                    @click="copyKey(row.objectKey)"
                                >
                                    {{ row.objectKey }}
                                </button>
                            </td>
                            <td>
                                <div class="flex items-center justify-end gap-1">
                                    <UButton color="error" variant="soft" size="sm" @click="removeAttachment(row)">{{ t('common.delete') }}</UButton>
                                </div>
                            </td>
                        </tr>
                        <tr v-if="!att.length">
                            <td colspan="5" class="whitespace-normal">
                                <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                    <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">📎</span>
                                    <p class="app-text-strong text-sm font-bold">{{ t('admin.tableEmpty') }}</p>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>

            <div v-if="attTotal > attPageSize" class="mt-3 flex items-center justify-end gap-2 text-xs">
                <UButton color="neutral" variant="outline" size="sm" :disabled="attPage <= 1" @click="goPage(attPage - 1)">{{ t('admin.prevPage') }}</UButton>
                <span class="app-text-muted tabular-nums">{{ attPage }} / {{ Math.ceil(attTotal / attPageSize) }}</span>
                <UButton color="neutral" variant="outline" size="sm" :disabled="attPage >= Math.ceil(attTotal / attPageSize)" @click="goPage(attPage + 1)">
                    {{ t('admin.nextPage') }}
                </UButton>
            </div>
        </UCard>
    </div>
</template>
