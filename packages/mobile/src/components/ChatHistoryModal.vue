<script setup lang="ts">
import { formatDate, type ConversationSummary } from '@commons/contract';
import { IonButtons, IonContent, IonHeader, IonModal, IonTitle, IonToolbar } from '@ionic/vue';
import { useI18n } from 'vue-i18n';

defineProps<{
    isOpen: boolean;
    conversations: ConversationSummary[];
}>();

const emit = defineEmits<{
    close: [];
    'new-chat': [];
    select: [conv: ConversationSummary];
    rename: [conv: ConversationSummary, event: Event];
    delete: [id: string, event: Event];
}>();

const { t } = useI18n();
</script>

<template>
    <ion-modal :is-open="isOpen" @did-dismiss="emit('close')">
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-title class="text-sm font-black">{{ t('nav.conversations') }}</ion-title>
                <ion-buttons slot="end">
                    <ion-button color="medium" fill="clear" type="button" :aria-label="t('common.close')" @click="emit('close')">✕</ion-button>
                </ion-buttons>
            </ion-toolbar>
        </ion-header>
        <ion-content class="ion-padding">
            <ion-button color="primary" fill="solid" class="mb-3" @click="emit('new-chat')">＋ {{ t('chat.newChat') }}</ion-button>
            <ul class="space-y-2">
                <li
                    v-for="c in conversations"
                    :key="c.id"
                    class="app-border-line app-bg-surface flex items-center justify-between rounded-2xl border p-3 shadow-sm"
                >
                    <button type="button" class="min-w-0 flex-1 text-left" @click="emit('select', c)">
                        <p class="truncate text-xs font-semibold">{{ c.title }}</p>
                        <p class="app-text-faint text-xxs mt-0.5">{{ formatDate(c.updatedAt) }}</p>
                    </button>
                    <button
                        type="button"
                        class="app-text-faint ml-2 p-1"
                        :aria-label="t('chat.renameConversation')"
                        :title="t('chat.renameConversation')"
                        @click="emit('rename', c, $event)"
                    >
                        ✏️
                    </button>
                    <button type="button" class="app-text-faint ml-1 p-1" :aria-label="t('common.delete')" @click="emit('delete', c.id, $event)">🗑</button>
                </li>
                <li v-if="!conversations.length" class="app-text-faint py-8 text-center text-xs">{{ t('chat.noMessages') }}</li>
            </ul>
        </ion-content>
    </ion-modal>
</template>
