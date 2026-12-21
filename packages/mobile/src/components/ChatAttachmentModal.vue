<script setup lang="ts">
import { formatBytes, type AttachmentRecord } from '@commons/contract';
import { IonButtons, IonContent, IonHeader, IonModal, IonTitle, IonToolbar } from '@ionic/vue';
import { useI18n } from 'vue-i18n';
import { renderableMediaUrl } from '../utils/media-url';

defineProps<{
    isOpen: boolean;
    nativeShell: boolean;
    uploading: boolean;
    loading: boolean;
    options: AttachmentRecord[];
    pendingIds: string[];
}>();

const emit = defineEmits<{
    close: [];
    'attach-from-device': [source: 'photo' | 'file'];
    pick: [item: AttachmentRecord];
}>();

const { t } = useI18n();
</script>

<template>
    <ion-modal :is-open="isOpen" @did-dismiss="emit('close')">
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-title class="text-sm font-black">{{ t('chat.attach') }}</ion-title>
                <ion-buttons slot="end">
                    <ion-button color="medium" fill="clear" type="button" class="px-2" :aria-label="t('common.close')" @click="emit('close')"> ✕ </ion-button>
                </ion-buttons>
            </ion-toolbar>
        </ion-header>
        <ion-content class="ion-padding">
            <div class="flex gap-2">
                <ion-button
                    color="medium"
                    fill="outline"
                    v-if="nativeShell"
                    type="button"
                    class="flex-1 py-2"
                    :disabled="uploading"
                    @click="emit('attach-from-device', 'photo')"
                >
                    📷 {{ t('attachments.takePhoto') }}
                </ion-button>
                <ion-button color="medium" fill="outline" type="button" class="flex-1 py-2" :disabled="uploading" @click="emit('attach-from-device', 'file')">
                    {{ uploading ? t('attachments.uploading') : t('chat.uploadAndAttach') }}
                </ion-button>
            </div>

            <div v-if="loading" class="mt-3 space-y-2">
                <div v-for="i in 3" :key="i" class="app-bg-surface-3 h-12 animate-pulse rounded-md" />
            </div>
            <div v-else-if="options.length" class="mt-3 space-y-2">
                <button
                    v-for="item in options"
                    :key="item.id"
                    type="button"
                    class="app-border-line app-bg-surface flex w-full items-center gap-3 rounded-2xl border p-2.5 text-left shadow-sm"
                    @click="emit('pick', item)"
                >
                    <span class="app-bg-surface-3 flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg">
                        <!-- 缩略图走媒体白名单：列表里的相对地址在原生壳解析到 capacitor://localhost 必裂图，守卫返回空串时回退占位图标 -->
                        <img
                            v-if="item.isImage && renderableMediaUrl(item.url)"
                            :src="renderableMediaUrl(item.url)"
                            :alt="item.filename"
                            class="h-full w-full object-cover"
                        />
                        <span v-else class="text-sm">📄</span>
                    </span>
                    <span class="min-w-0 flex-1">
                        <span class="block truncate text-xs font-bold">{{ item.filename }}</span>
                        <span class="app-text-faint text-xxs">{{ formatBytes(item.size) }}</span>
                    </span>
                    <ion-badge color="success" v-if="pendingIds.includes(item.id)" class="text-xxs shrink-0">✓</ion-badge>
                </button>
            </div>
            <p v-else class="app-text-faint mt-6 text-center text-xs">{{ t('attachments.empty') }}</p>
        </ion-content>
    </ion-modal>
</template>
