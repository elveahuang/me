<script setup lang="ts">
defineProps<{
    title?: string | null;
    description?: string | null;
}>();
</script>

<template>
    <UCard :ui="{ body: 'p-0' }" class="my-3 p-4">
        <div v-if="title" class="text-base font-semibold">{{ title }}</div>
        <div v-if="description" class="app-text-muted mt-0.5 text-sm">{{ description }}</div>
        <div class="mt-2">
            <slot />
        </div>
    </UCard>
</template>
