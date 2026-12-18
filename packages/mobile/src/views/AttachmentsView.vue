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
import { loadErrorMessage, useSequencedLoad } from '../composables/useSequencedLoad';
import { isNativeShell, pickFiles, uploadAttachment } from '../composables/useUpload';
import PageShell from './PageShell.vue';

const { t, locale } = useI18n();
const { confirmDialog } = useDialog();

/** 原生壳才提供「拍照/相册」入口，浏览器保留单文件选择器即可 */
const nativeShell = isNativeShell();

const items = ref<AttachmentRecord[]>([]);
const total = ref(0);
const page = ref(1);
const pageSize = 10;
// 首帧即加载态：数据要等 onMounted/onIonViewWillEnter 之后的请求，初值 false 会让「暂无…」空态先闪一帧
const { loading, error, begin } = useSequencedLoad();
const uploading = ref(false);
const { success, flashSuccess } = useFlashSuccess(3000);
const keyword = ref('');
const category = ref('all');
const showCategorySheet = ref(false);
const progress = ref(0);

const totalPages = computed(() => Math.max(1, Math.ceil(total.value / pageSize)));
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

/** 分类切换、搜索防抖与下拉刷新共用 load()：先发后回的旧响应会把上一个条件的列表写回来（守卫在 useSequencedLoad） */
async function load(reset = false) {
    const guard = begin();
    if (reset) page.value = 1;
    try {
        const query = new URLSearchParams({ page: String(page.value), pageSize: String(pageSize) });
        if (category.value !== 'all') query.set('category', category.value);
        if (keyword.value.trim()) query.set('keyword', keyword.value.trim());
        const data = await api<AttachmentsResponse>(`/api/attachments?${query.toString()}`);
        if (guard.isStale()) return;
        items.value = data.attachments;
        total.value = data.total;
        // 删除末页最后一条后 page 会越界，钳回最后一页而不是停在越界的空页
        const maxPage = Math.max(1, Math.ceil(data.total / pageSize));
        if (page.value > maxPage) {
            page.value = maxPage;
            void load();
            return;
        }
    } catch (e) {
        if (guard.isStale()) return;
        // 失败时清空列表：否则列表走空态，"接口挂了"会被读成"还没有附件"；
        // 分页脚注按 total 渲染，留着上一次成功的 total 会与错误横幅并存且页码可点
        items.value = [];
        total.value = 0;
        error.value = loadErrorMessage(e);
    } finally {
        guard.finish();
    }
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
    void load(true);
}

function changeCategory(value: string) {
    category.value = value;
    showCategorySheet.value = false;
    void load(true);
}

/** 选择文件并上传。原生壳下「拍照」走系统相机/相册，其余走文件选择器 */
async function pickAndUpload(source: 'file' | 'photo' = 'file') {
    error.value = '';
    success.value = '';
    let files: Awaited<ReturnType<typeof pickFiles>> = [];
    try {
        files = source === 'photo' ? await pickFiles({ source: 'photo', accept: 'image/*' }) : await pickFiles({ accept: '*/*', multiple: true });
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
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
    if (failures.length) error.value = failures.join(t('common.listSep'));
}

async function remove(item: AttachmentRecord) {
    if (!(await confirmDialog(t('attachments.deleteConfirm', { name: item.filename })))) return;
    try {
        await api(`/api/attachments/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        flashSuccess(t('common.deleted'), 2500);
        await load();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

async function openAttachment(item: AttachmentRecord) {
    try {
        const res = await api<{ url: string }>(`/api/attachments/${encodeURIComponent(item.id)}/url`);
        if (!res.url) throw new Error('empty');
        window.open(res.url, '_blank', 'noopener');
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

/**
 * 图片缩略图：列表接口已经签发可访问地址，优先使用。
 * 地址缺失时只有浏览器能回退到下载代理（同源 cookie 鉴权）；原生壳的 <img> 带不上 Bearer，
 * 服务端也只读 Authorization 而不认 ?t= 查询参数，硬拼 token 只会得到 401 裂图。
 */
function thumbUrl(item: AttachmentRecord): string {
    if (item.url) return item.url;
    return nativeShell ? '' : apiUrl(`/api/attachments/${encodeURIComponent(item.id)}/raw`);
}

const previewUrl = ref('');
function preview(item: AttachmentRecord) {
    if (item.isImage && item.url) previewUrl.value = item.url;
}
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-buttons slot="start">
                    <ion-back-button default-href="/tabs/me" text="" />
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
                <ion-searchbar v-model="keyword" :placeholder="t('attachments.searchPlaceholder')" :debounce="300" class="p-0 text-xs" @ion-input="onSearch" />
            </ion-toolbar>
            <div class="flex items-center gap-2 px-4 pb-2">
                <button
                    type="button"
                    class="text-xxs app-bg-surface-3 app-border-line app-text-soft app-bg-brand-soft app-text-brand-text app-border-brand-soft inline-flex items-center gap-1 rounded-full border px-2 py-0.5 leading-normal font-semibold"
                    @click="showCategorySheet = true"
                >
                    🗂 {{ categoryLabel }}
                </button>
                <span class="app-text-faint text-xs">{{ t('attachments.totalCount', { n: total }) }}</span>
            </div>
        </ion-header>

        <ion-content>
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
                            @click="preview(item)"
                        >
                            <img v-if="item.isImage && thumbUrl(item)" :src="thumbUrl(item)" :alt="item.filename" class="h-full w-full object-cover" />
                            <span v-else class="text-lg">{{ item.isImage ? '🖼️' : '📄' }}</span>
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

                <div v-else-if="!error" class="app-text-faint py-16 text-center text-xs">
                    <p class="mb-2 text-3xl">📎</p>
                    <p class="font-bold">{{ t('attachments.empty') }}</p>
                    <p class="mt-1">{{ t('attachments.emptyHint') }}</p>
                </div>

                <!-- 分页 -->
                <AppPagination
                    :page="page"
                    :total-pages="totalPages"
                    @prev="
                        page -= 1;
                        load();
                    "
                    @next="
                        page += 1;
                        load();
                    "
                />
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
