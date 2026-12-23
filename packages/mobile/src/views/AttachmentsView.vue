<script setup lang="ts">
import {
    ATTACHMENT_CATEGORIES,
    formatBytes,
    formatDate,
    presetText,
    type AttachmentRecord,
    type AttachmentsResponse,
    type PresetItem,
} from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import {
    IonActionSheet,
    IonBackButton,
    IonButtons,
    IonContent,
    IonHeader,
    IonModal,
    IonRefresher,
    IonRefresherContent,
    IonSearchbar,
    IonTitle,
    IonToolbar,
    onIonViewWillEnter,
} from '@ionic/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, apiUrl, extractApiError } from '../api/auth';
import AppPagination from '../components/AppPagination.vue';
import { useDialog } from '../composables/useDialog';
import { useFlashSuccess } from '../composables/useFlashSuccess';
import { useIonContentScroll } from '../composables/useIonContentScroll';
import { loadErrorMessage } from '../composables/useSequencedLoad';
import { isNativeShell, pickFiles, uploadAttachment } from '../composables/useUpload';
import { renderableMediaUrl } from '../utils/media-url';
import { safeExternalUrl } from '../utils/nav-link';
import PageShell from './PageShell.vue';

const { t, locale } = useI18n();
const { confirmDialog } = useDialog();
const queryClient = useQueryClient();

/** 原生壳才提供「拍照/相册」入口，浏览器保留单文件选择器即可 */
const nativeShell = isNativeShell();

const page = ref(1);
const pageSize = 10;
const keyword = ref('');
const category = ref('all');
const actionError = ref('');
const uploading = ref(false);
const { success, flashSuccess } = useFlashSuccess(3000);
const showCategorySheet = ref(false);
const progress = ref(0);
/** 切换筛选 / 翻页后让内容区回到顶部（见 useIonContentScroll） */
const { contentRef, scrollToTop } = useIonContentScroll();

const listQuery = useQuery({
    queryKey: computed(() =>
        queryKeys.attachments.list({
            page: page.value,
            pageSize,
            category: category.value === 'all' ? '' : category.value,
            keyword: keyword.value.trim(),
        }),
    ),
    queryFn: async ({ signal }) => {
        const query = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize) });
        if (category.value !== 'all') query.set('category', category.value);
        if (keyword.value.trim()) query.set('keyword', keyword.value.trim());
        return api<AttachmentsResponse>(`/api/attachments?${query.toString()}`, { signal });
    },
    staleTime: 30_000,
});

const items = computed<AttachmentRecord[]>(() => (listQuery.isError.value ? [] : (listQuery.data.value?.attachments ?? [])));
const total = computed(() => (listQuery.isError.value ? 0 : (listQuery.data.value?.total ?? 0)));
// 首帧即加载态
const loading = computed(() => listQuery.isPending.value && !listQuery.data.value);
const error = computed(() => actionError.value || (listQuery.error.value ? loadErrorMessage(listQuery.error.value) : ''));

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
/** 是否处于筛选 / 搜索条件下：决定空态文案是「没有附件」还是「没有匹配结果」 */
const isFiltering = computed(() => keyword.value.trim() !== '' || category.value !== 'all');
/** 契约的分类展示名带中英两份，按当前语言取（英文界面不再露出中文枚举值） */
const categoryText = (item: PresetItem) => presetText(item, locale.value);
const categoryLabel = computed(() => {
    if (category.value === 'all') return t('common.all');
    const found = ATTACHMENT_CATEGORIES.find((item) => item.value === category.value);
    return found ? categoryText(found) : category.value;
});

/** 动作表文案要随语言切换响应更新，不能在 setup 里一次性构造 */
const categoryActions = computed(() => [
    { text: t('common.all'), handler: () => changeCategory('all') },
    ...ATTACHMENT_CATEGORIES.map((item) => ({ text: categoryText(item), handler: () => changeCategory(item.value) })),
    { text: t('common.cancel'), role: 'cancel' },
]);

/** 分类切换、搜索防抖与下拉刷新共用 refetch：先发后回的旧响应由 Query 按 queryKey 丢弃 */
async function load(reset = false) {
    if (reset) page.value = 1;
    await listQuery.refetch();
}

async function handleRefresh(event: CustomEvent) {
    await load(true);
    (event.target as HTMLIonRefresherElement).complete();
}

// Ionic 路由栈保活：从上传/删除等操作返回时组件不重建，onMounted 不会再次触发。
// 首次进入本钩子同样触发（早于 mounted），加载只挂这里即可。
onIonViewWillEnter(() => load(true));

/** ion-searchbar 自带 :debounce="300"，无需再叠一层手写定时器 */
function onSearch() {
    scrollToTop();
    void load(true);
}

function changeCategory(value: string) {
    category.value = value;
    showCategorySheet.value = false;
    scrollToTop();
    void load(true);
}

/** 翻页：越界点击（按钮已 disabled，这里是兜底）直接忽略 */
function changePage(next: number) {
    if (next < 1 || next > totalPages.value) return;
    page.value = next;
    scrollToTop();
    void load();
}

/** 清除筛选：恢复默认条件并回到顶部，避免停在上一次筛选的滚动位置 */
function resetFilters() {
    keyword.value = '';
    category.value = 'all';
    scrollToTop();
    void load(true);
}

/**
 * 选择文件并上传。原生壳下「拍照」走系统相机/相册，其余走文件选择器。
 * 文件选择器必须在本函数的同步调用栈里打开（pickViaInput 在首个 await 之前就 input.click()）：
 * iOS / Safari 只认「用户手势内」的点击，先 await 别的请求再打开会被静默拒绝。
 */
async function pickAndUpload(source: 'file' | 'photo' = 'file') {
    actionError.value = '';
    success.value = '';
    let files: Awaited<ReturnType<typeof pickFiles>> = [];
    try {
        files = source === 'photo' ? await pickFiles({ source: 'photo', accept: 'image/*' }) : await pickFiles({ accept: '*/*', multiple: true });
    } catch (e) {
        actionError.value = extractApiError(e, t('common.error'));
        return;
    }
    if (!files.length) return;

    uploading.value = true;
    progress.value = 0;
    let done = 0;
    const failures: string[] = [];
    for (let i = 0; i < files.length; i += 1) {
        const file = files[i]!;
        try {
            await uploadAttachment(file, category.value === 'all' ? 'other' : category.value, (percent) => {
                // 总体进度：已完成文件数 + 当前文件百分比
                progress.value = Math.round(((i + percent / 100) / files.length) * 100);
            });
            done += 1;
        } catch (e) {
            failures.push(`${file.name}${t('common.colon')}${extractApiError(e, t('common.error'))}`);
        }
    }
    uploading.value = false;
    progress.value = 0;

    if (done) {
        flashSuccess(t('attachments.uploadedCount', { n: done }));
        await load(true);
    }
    if (failures.length) actionError.value = failures.join(t('common.listSep'));
}

async function remove(item: AttachmentRecord) {
    if (!(await confirmDialog(t('attachments.deleteConfirm', { name: item.filename })))) return;
    try {
        await api(`/api/attachments/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        flashSuccess(t('common.deleted'), 2500);
        await queryClient.invalidateQueries({ queryKey: queryKeys.attachments.all });
    } catch (e) {
        actionError.value = extractApiError(e, t('common.error'));
    }
}

async function openAttachment(item: AttachmentRecord) {
    try {
        const res = await api<{ url: string }>(`/api/attachments/${encodeURIComponent(item.id)}/url`);
        if (!res.url) throw new Error('empty');
        // 服务端签发的地址同样过外链白名单：先按 API_BASE 绝对化，再只放行 http(s)；
        // 其它协议、协议相对地址与解析不出的值一律按失败处理，不交给 window.open
        const target = safeExternalUrl(apiUrl(res.url));
        if (!target) throw new Error('empty');
        window.open(target, '_blank', 'noopener');
    } catch (e) {
        actionError.value = extractApiError(e, t('common.error'));
    }
}

/**
 * 图片缩略图与预览地址：列表接口已经签发可访问地址，优先使用。
 * 地址缺失时只有浏览器能回退到下载代理（同源 cookie 鉴权）；原生壳的 <img> 带不上 Bearer，
 * 服务端也只读 Authorization 而不认 ?t= 查询参数，硬拼 token 只会得到 401 裂图。
 * 协议白名单与原生壳判定统一在 renderableMediaUrl。
 */
function mediaUrl(item: AttachmentRecord): string {
    return renderableMediaUrl(item.url || `/api/attachments/${encodeURIComponent(item.id)}/raw`);
}

const previewUrl = ref('');
function preview(item: AttachmentRecord) {
    if (!item.isImage) return;
    const url = mediaUrl(item);
    if (url) previewUrl.value = url;
}
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-buttons slot="start">
                    <ion-back-button default-href="/tabs/me" text="" :aria-label="t('common.back')" />
                </ion-buttons>
                <ion-title class="text-lg font-black">{{ t('attachments.title') }}</ion-title>
                <ion-button
                    slot="end"
                    color="medium"
                    fill="clear"
                    v-if="nativeShell"
                    type="button"
                    class="mr-1 px-2.5 py-1"
                    :disabled="uploading"
                    :title="t('attachments.takePhoto')"
                    :aria-label="t('attachments.takePhoto')"
                    @click="pickAndUpload('photo')"
                >
                    📷
                </ion-button>
                <ion-button
                    slot="end"
                    color="primary"
                    fill="clear"
                    type="button"
                    class="mr-2 px-3 py-1 [--background:var(--app-primary-color-soft)] [--color:var(--app-primary-color-text)]"
                    :disabled="uploading"
                    @click="pickAndUpload('file')"
                >
                    {{ uploading ? `${progress}%` : t('attachments.upload') }}
                </ion-button>
            </ion-toolbar>
            <ion-toolbar class="px-2">
                <ion-searchbar
                    v-model="keyword"
                    :placeholder="t('attachments.searchPlaceholder')"
                    :aria-label="t('attachments.searchPlaceholder')"
                    :debounce="300"
                    class="p-0 text-xs"
                    @ion-input="onSearch"
                />
            </ion-toolbar>
            <div class="flex items-center gap-2 px-4 pb-2">
                <!-- 分类入口只有一种状态：此前同时挂着默认态（app-bg-surface-3 等）与品牌软色两组类，靠声明顺序决胜负 -->
                <button
                    type="button"
                    class="text-xxs app-bg-brand-soft app-border-brand-soft app-text-brand-text inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold"
                    @click="showCategorySheet = true"
                >
                    🗂 {{ categoryLabel }}
                </button>
                <span class="app-text-faint text-xs">{{ t('attachments.totalCount', { n: total }) }}</span>
            </div>
        </ion-header>

        <ion-content ref="contentRef">
            <ion-refresher slot="fixed" @ion-refresh="handleRefresh">
                <ion-refresher-content :pulling-text="t('common.pullToRefresh')" refreshing-spinner="crescent" />
            </ion-refresher>

            <div class="space-y-3 p-4">
                <div
                    v-if="error"
                    class="app-bg-danger-soft app-border-danger-soft app-text-danger flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
                >
                    <span>{{ error }}</span>
                    <ion-button
                        color="primary"
                        fill="clear"
                        type="button"
                        class="text-xxs shrink-0 px-3 py-1 [--background:var(--app-primary-color-soft)] [--color:var(--app-primary-color-text)]"
                        @click="load(true)"
                    >
                        {{ t('common.retry') }}
                    </ion-button>
                </div>
                <div
                    v-if="success"
                    class="app-bg-success-soft app-border-success-soft app-text-success flex gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
                >
                    {{ success }}
                </div>

                <!-- 上传进度 -->
                <div v-if="uploading" class="app-border-line app-bg-surface rounded-2xl border p-3 shadow-sm">
                    <div class="flex items-center justify-between text-xs">
                        <span>{{ t('attachments.uploading') }}</span>
                        <span class="font-bold">{{ progress }}%</span>
                    </div>
                    <div class="app-bg-surface-3 mt-2 h-1.5 w-full overflow-hidden rounded-full">
                        <div class="app-bg-brand h-full rounded-full transition-all" :style="{ width: `${progress}%` }" />
                    </div>
                </div>

                <div v-if="loading && !items.length" class="space-y-2">
                    <div v-for="i in 4" :key="i" class="app-bg-surface-3 h-16 animate-pulse rounded-md" />
                </div>

                <div v-else-if="items.length" class="space-y-2">
                    <div v-for="item in items" :key="item.id" class="app-border-line app-bg-surface flex items-center gap-3 rounded-2xl border p-3 shadow-sm">
                        <button
                            type="button"
                            class="app-bg-surface-3 flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl"
                            :aria-label="item.isImage ? t('attachments.preview') : item.filename"
                            @click="preview(item)"
                        >
                            <img v-if="item.isImage && mediaUrl(item)" :src="mediaUrl(item)" :alt="item.filename" class="h-full w-full object-cover" />
                            <span v-else class="text-lg" aria-hidden="true">{{ item.isImage ? '🖼️' : '📄' }}</span>
                        </button>
                        <div class="min-w-0 flex-1" @click="preview(item)">
                            <p class="truncate text-xs font-bold">{{ item.filename }}</p>
                            <p class="app-text-faint text-xxs mt-0.5">{{ formatBytes(item.size) }} · {{ formatDate(item.createdAt) }}</p>
                        </div>
                        <div class="flex shrink-0 items-center gap-2">
                            <ion-button color="medium" fill="clear" type="button" class="px-2 py-1 text-xs" @click="openAttachment(item)">
                                {{ t('common.viewDetail') }}
                            </ion-button>
                            <ion-button color="medium" fill="clear" type="button" class="px-2 py-1 text-xs" @click="remove(item)">
                                {{ t('common.delete') }}
                            </ion-button>
                        </div>
                    </div>
                </div>

                <!-- 空态分两种：没有任何附件，或筛选 / 搜索条件下没有命中；加载失败时（error）只留上面的错误条 -->
                <div v-else-if="!error" class="app-text-faint py-16 text-center text-xs">
                    <template v-if="isFiltering">
                        <p class="mb-2 text-3xl" aria-hidden="true">🔍</p>
                        <p class="font-bold">{{ t('common.noMatch') }}</p>
                        <button
                            type="button"
                            class="app-bg-surface-3 app-text-brand mt-3 rounded-xl px-3 py-1.5 font-bold transition-transform active:scale-95"
                            @click="resetFilters"
                        >
                            {{ t('common.clearFilter') }}
                        </button>
                    </template>
                    <template v-else>
                        <p class="mb-2 text-3xl" aria-hidden="true">📎</p>
                        <p class="font-bold">{{ t('attachments.empty') }}</p>
                        <p class="mt-1">{{ t('attachments.emptyHint') }}</p>
                    </template>
                </div>

                <!-- 分页 -->
                <AppPagination :page="page" :total-pages="totalPages" @prev="changePage(page - 1)" @next="changePage(page + 1)" />
            </div>
        </ion-content>

        <ion-action-sheet :is-open="showCategorySheet" :header="t('attachments.title')" :buttons="categoryActions" @did-dismiss="showCategorySheet = false" />

        <!-- 图片预览：交给 ion-modal 统一处理 Esc / 遮罩关闭、焦点圈闭与滚动锁 -->
        <ion-modal :is-open="!!previewUrl" class="preview-modal" @did-dismiss="previewUrl = ''">
            <ion-content :scroll-y="false" class="preview-modal-content">
                <div class="relative flex h-full w-full items-center justify-center p-4" @click="previewUrl = ''">
                    <button
                        type="button"
                        class="app-bg-surface-3 app-text-strong absolute top-4 right-4 z-10 flex h-11 w-11 items-center justify-center rounded-full text-lg"
                        :aria-label="t('common.close')"
                        @click.stop="previewUrl = ''"
                    >
                        ✕
                    </button>
                    <img :src="previewUrl" :alt="t('attachments.preview')" class="max-h-full max-w-full rounded-xl object-contain" @click.stop />
                </div>
            </ion-content>
        </ion-modal>
    </PageShell>
</template>
