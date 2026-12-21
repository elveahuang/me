<script setup lang="ts">
import type { AgentSummary } from '@commons/contract';
import { IonButtons, IonContent, IonHeader, IonModal, IonSearchbar, IonTitle, IonToolbar } from '@ionic/vue';
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';

const props = defineProps<{
    isOpen: boolean;
    agentId: string;
    agents: AgentSummary[];
    loading: boolean;
    error: string;
}>();

const emit = defineEmits<{
    close: [];
    select: [id: string];
    retry: [];
}>();

const { t } = useI18n();
const agentSearch = ref('');

watch(
    () => props.isOpen,
    (open) => {
        if (open) agentSearch.value = '';
    },
);

const filteredAgents = computed(() => {
    const q = agentSearch.value.trim().toLowerCase();
    if (!q) return props.agents;
    return props.agents.filter((item) => item.name.toLowerCase().includes(q) || item.description?.toLowerCase().includes(q));
});
</script>

<template>
    <ion-modal :is-open="isOpen" @did-dismiss="emit('close')">
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-title class="text-sm font-black">{{ t('chat.selectAgent') }}</ion-title>
                <ion-buttons slot="end">
                    <ion-button color="medium" fill="clear" type="button" :aria-label="t('common.close')" @click="emit('close')">✕</ion-button>
                </ion-buttons>
            </ion-toolbar>
            <ion-toolbar class="px-2">
                <ion-searchbar
                    v-model="agentSearch"
                    :placeholder="t('chat.searchAgent')"
                    :aria-label="t('chat.searchAgent')"
                    :debounce="150"
                    class="p-0 text-xs"
                />
            </ion-toolbar>
        </ion-header>
        <ion-content class="ion-padding">
            <div v-if="loading" class="space-y-2">
                <div v-for="i in 4" :key="i" class="app-bg-surface-3 h-14 animate-pulse rounded-xl" />
            </div>
            <div
                v-else-if="error"
                class="app-bg-danger-soft app-border-danger-soft app-text-danger flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs leading-relaxed"
            >
                <span>{{ error }}</span>
                <ion-button color="primary" fill="clear" type="button" class="text-xxs shrink-0 px-3 py-1" @click="emit('retry')">{{
                    t('common.retry')
                }}</ion-button>
            </div>
            <div v-else-if="filteredAgents.length" class="space-y-2">
                <button
                    v-for="item in filteredAgents"
                    :key="item.id"
                    type="button"
                    class="app-border-line flex w-full items-center gap-3 rounded-2xl border p-3 text-left shadow-sm transition-colors"
                    :class="item.id === agentId ? 'app-bg-brand-soft app-border-brand-soft app-text-brand-text' : 'app-bg-surface app-active-bg-surface-3'"
                    @click="emit('select', item.id)"
                >
                    <span class="app-bg-surface-3 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-lg">
                        {{ item.emoji || item.avatar || '🤖' }}
                    </span>
                    <span class="min-w-0 flex-1">
                        <span class="block truncate text-xs font-bold">{{ item.name }}</span>
                        <span class="app-text-faint text-xxs mt-0.5 block truncate">{{ item.description || t('common.none') }}</span>
                    </span>
                    <span v-if="item.id === agentId" class="text-xs">✓</span>
                </button>
            </div>
            <p v-else class="app-text-faint py-8 text-center text-xs">{{ t('agents.noAgents') }}</p>
        </ion-content>
    </ion-modal>
</template>
