<script setup lang="ts">
import { extractApiError, formatBytes, type AttachmentRecord, type AttachmentsResponse } from '@commons/contract';
import { useI18n } from 'vue-i18n';
import { uploadAttachmentFile, type UploadLabels } from '~/lib/upload';

/**
 * 图片 URL 输入 + 附件选择器（管理端表单用）。
 *
 * 解决的问题：资讯封面、宣传栏配图这类字段原来只能手填 URL，
 * 但附件是 owner-only 且私有桶返回的是会过期的预签名地址——
 * 手填进去要么立刻失效、要么对别的用户不可见。
 * 已知边界：私有桶下 item.url 是限时预签名、/raw 代理仅附件所有者可访问，
 * 所以选中附件写入的引用对非所有者/未登录访客不保证长期可显示；
 * 公共读需要另建公开代理通道，不在本组件职责内。
 */
const props = withDefaults(defineProps<{ modelValue: string; category?: string; placeholder?: string }>(), {
    category: 'image',
    placeholder: '',
});

const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const { t } = useI18n();
const uploadLabels: UploadLabels = {
    nameRequired: t('attachments.uploadFileNoName'),
    fileEmpty: t('attachments.uploadFileEmpty'),
    fileTooLarge: (maxMb) => t('attachments.uploadFileTooLarge', { maxMb }),
    mimeTypeNotAllowed: (mimeType) => t('attachments.uploadFileMimeNotAllowed', { mimeType }),
    uploadTimeout: t('attachments.uploadTimeout'),
};

const open = ref(false);
const loading = ref(false);
const error = ref('');
const items = ref<AttachmentRecord[]>([]);
const uploading = ref(false);
const fileInput = ref<HTMLInputElement | null>(null);

const previewUrl = computed(() => props.modelValue || '');

async function load() {
    loading.value = true;
    error.value = '';
    try {
        const res = await $fetch<AttachmentsResponse>('/api/attachments', {
            query: { pageSize: 30, category: props.category === 'image' ? 'image' : undefined },
        });
        // 只列出图片类，避免在封面/配图场景选到 pdf 等非图片
        items.value = res.attachments.filter((a) => a.isImage);
    } catch (e) {
        error.value = extractApiError(e, t('common.loadFailed'));
    } finally {
        loading.value = false;
    }
}

function choose(item: AttachmentRecord) {
    // 公开桶 url 是稳定公共地址；私有桶 url 是限时预签名，/raw 兜底也仅所有者可见——私有桶配置下选出的封面不保证访客长期可见
    emit('update:modelValue', item.url || `/api/attachments/${encodeURIComponent(item.id)}/raw`);
    open.value = false;
}

async function uploadAndChoose(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    uploading.value = true;
    error.value = '';
    try {
        const created = await uploadAttachmentFile(file, 'image', uploadLabels);
        emit('update:modelValue', created.url || `/api/attachments/${encodeURIComponent(created.id)}/raw`);
        open.value = false;
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    } finally {
        uploading.value = false;
    }
}

watch(open, (value) => {
    if (value) void load();
});
</script>

<template>
    <div class="space-y-2">
        <div class="flex gap-2">
            <UInput
                size="sm"
                :ui="{ base: 'font-mono text-xs' }"
                :value="modelValue"
                :aria-label="placeholder || t('adminForm.imageUrlPlaceholder')"
                :placeholder="placeholder || t('adminForm.imageUrlPlaceholder')"
                class="flex-1"
                @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
            />
            <UButton color="neutral" variant="outline" size="sm" type="button" class="shrink-0" @click="open = true">
                {{ t('adminForm.pickFromAttachments') }}
            </UButton>
            <UButton color="neutral" variant="ghost" size="sm" v-if="modelValue" type="button" class="shrink-0" @click="emit('update:modelValue', '')">
                {{ t('common.clear') }}
            </UButton>
        </div>
        <img v-if="previewUrl" :src="previewUrl" :alt="modelValue" class="app-border-line max-h-32 rounded-lg border object-cover" />

        <UModal v-model:open="open" :title="t('adminForm.pickFromAttachments')">
            <template #body>
                <div class="space-y-3">
                    <div>
                        <UButton color="neutral" variant="outline" size="sm" type="button" :disabled="uploading" @click="fileInput?.click()">
                            {{ uploading ? t('attachments.uploading') : t('adminForm.uploadImage') }}
                        </UButton>
                        <input ref="fileInput" type="file" accept="image/*" class="hidden" @change="uploadAndChoose" />
                    </div>

                    <p v-if="error" class="app-text-danger">{{ error }}</p>

                    <div v-if="loading" class="grid grid-cols-3 gap-2">
                        <USkeleton v-for="i in 6" :key="i" class="h-24 rounded-lg" />
                    </div>
                    <div v-else-if="items.length" class="grid max-h-80 grid-cols-3 gap-2 overflow-y-auto">
                        <button
                            v-for="item in items"
                            :key="item.id"
                            type="button"
                            class="app-border-line app-hover-border-brand overflow-hidden rounded-lg border transition-colors"
                            :title="`${item.filename} · ${formatBytes(item.size)}`"
                            @click="choose(item)"
                        >
                            <img
                                :src="item.url || `/api/attachments/${encodeURIComponent(item.id)}/raw`"
                                :alt="item.filename"
                                class="h-24 w-full object-cover"
                            />
                        </button>
                    </div>
                    <p v-else class="app-text-faint py-8 text-center text-xs">{{ t('attachments.emptyHint') }}</p>
                </div>
            </template>
        </UModal>
    </div>
</template>
