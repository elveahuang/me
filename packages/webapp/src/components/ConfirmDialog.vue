<script setup lang="ts">
import { useI18n } from 'vue-i18n';

/**
 * 全局确认弹窗（由 useConfirm 通过 Nuxt UI useOverlay 打开）。
 * 取代浏览器原生 confirm()：与全站 Nuxt UI 对话框保持同一主题、焦点圈闭与 Esc/遮罩关闭行为。
 */
const props = withDefaults(
    defineProps<{
        open: boolean;
        message: string;
        title?: string;
        confirmLabel?: string;
        cancelLabel?: string;
        tone?: 'primary' | 'danger';
    }>(),
    { title: '', confirmLabel: '', cancelLabel: '', tone: 'primary' },
);

const emit = defineEmits<{
    'update:open': [value: boolean];
    close: [value: boolean];
    'after:leave': [];
}>();

const { t } = useI18n();
const settled = ref(false);

watch(
    () => props.open,
    (open) => {
        if (open) settled.value = false;
    },
    { immediate: true },
);

function respond(value: boolean) {
    if (settled.value) return;
    settled.value = true;
    emit('close', value);
}
</script>

<template>
    <UModal
        :open="props.open"
        :title="props.title || t('common.confirm')"
        :ui="{ content: 'sm:max-w-md' }"
        @update:open="(value: boolean) => !value && respond(false)"
        @after:leave="emit('after:leave')"
    >
        <template #body>
            <p class="app-text-soft text-sm leading-relaxed whitespace-pre-wrap">{{ props.message }}</p>
        </template>
        <template #footer>
            <UButton color="neutral" variant="outline" type="button" @click="respond(false)">{{ props.cancelLabel || t('common.cancel') }}</UButton>
            <UButton :color="props.tone === 'danger' ? 'error' : 'primary'" variant="solid" type="button" @click="respond(true)">{{
                props.confirmLabel || t('common.confirm')
            }}</UButton>
        </template>
    </UModal>
</template>
