<script setup lang="ts">
defineProps<{
    title?: string | null;
    description?: string | null;
}>();
</script>

<template>
    <div class="app-border-line app-bg-surface my-2.5 rounded-2xl border p-3.5 shadow-sm">
        <div v-if="title" class="text-sm font-semibold">{{ title }}</div>
        <div v-if="description" class="app-text-muted mt-0.5 text-xs">{{ description }}</div>
        <div class="mt-2">
            <slot />
        </div>
    </div>
</template>
