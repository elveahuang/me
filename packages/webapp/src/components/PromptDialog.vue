<script setup lang="ts">
import { useI18n } from 'vue-i18n';

/**
 * 全局输入弹窗（由 useConfirm 的 promptDialog 通过 Nuxt UI useOverlay 打开）。
 * 取代浏览器原生 prompt()：确认返回去掉首尾空白后的字符串，取消/关闭返回 null。
 */
const props = withDefaults(
    defineProps<{
        open: boolean;
        message?: string;
        title?: string;
        placeholder?: string;
        defaultValue?: string;
        confirmLabel?: string;
        cancelLabel?: string;
    }>(),
    { message: '', title: '', placeholder: '', defaultValue: '', confirmLabel: '', cancelLabel: '' },
);

const emit = defineEmits<{
    'update:open': [value: boolean];
    close: [value: string | null];
    'after:leave': [];
}>();

const { t } = useI18n();
const value = ref('');
const settled = ref(false);

watch(
    () => props.open,
    (open) => {
        if (open) {
            value.value = props.defaultValue;
            settled.value = false;
        }
    },
    { immediate: true },
);

function respond(confirmed: boolean) {
    if (settled.value) return;
    settled.value = true;
    emit('close', confirmed ? value.value.trim() : null);
}
</script>

<template>
    <UModal
        :open="props.open"
        :title="props.title || t('common.confirm')"
        :ui="{ content: 'sm:max-w-md' }"
        @update:open="(v: boolean) => !v && respond(false)"
        @after:leave="emit('after:leave')"
    >
        <template #body>
            <p v-if="props.message" class="app-text-soft mb-3 text-sm leading-relaxed whitespace-pre-wrap">{{ props.message }}</p>
            <UInput
                v-model="value"
                :placeholder="props.placeholder"
                :aria-label="props.title || t('common.confirm')"
                class="w-full"
                @keyup.enter="respond(true)"
            />
        </template>
        <template #footer>
            <UButton color="neutral" variant="outline" type="button" @click="respond(false)">{{ props.cancelLabel || t('common.cancel') }}</UButton>
            <UButton color="primary" variant="solid" type="button" @click="respond(true)">{{ props.confirmLabel || t('common.confirm') }}</UButton>
        </template>
    </UModal>
</template>
