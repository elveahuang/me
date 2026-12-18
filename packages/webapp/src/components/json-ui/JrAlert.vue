<script setup lang="ts">
import { computed } from 'vue';

const props = withDefaults(
    defineProps<{
        message?: string | null;
        level?: 'info' | 'success' | 'warning' | 'danger' | null;
    }>(),
    { level: 'info' },
);

const alertToneClasses: Record<string, string> = {
    info: 'app-bg-info-soft app-border-info-soft app-text-info',
    success: 'app-bg-success-soft app-border-success-soft app-text-success',
    warning: 'app-bg-warning-soft app-border-warning-soft app-text-warning',
    danger: 'app-bg-danger-soft app-border-danger-soft app-text-danger',
};

const cls = computed(() => alertToneClasses[props.level ?? 'info'] ?? alertToneClasses.info);
</script>

<template>
    <div :class="['my-3 flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed', cls]" role="alert">{{ message }}</div>
</template>
