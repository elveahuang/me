<script setup lang="ts">
defineProps<{
    label?: string | null;
    value?: string | null;
    hint?: string | null;
}>();
</script>

<template>
    <div class="app-border-line app-bg-surface my-2.5 inline-flex min-w-32 flex-col rounded-2xl border px-3.5 py-2.5 shadow-sm">
        <span class="app-text-muted text-xs font-medium">{{ label }}</span>
        <span class="app-text-brand mt-1 text-xl font-bold tabular-nums">{{ value }}</span>
        <span v-if="hint" class="app-text-faint mt-0.5 text-xs">{{ hint }}</span>
    </div>
</template>
