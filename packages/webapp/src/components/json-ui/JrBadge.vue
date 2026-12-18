<script setup lang="ts">
import { badgeTone } from '@commons/contract';
import { computed } from 'vue';

const props = withDefaults(
    defineProps<{
        label?: string | null;
        tone?: 'info' | 'success' | 'warning' | 'danger' | 'neutral' | null;
    }>(),
    { tone: 'neutral' },
);

const cls = computed(() => badgeTone(props.tone));
</script>

<template>
    <span :class="['text-xxs my-0.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 leading-normal font-bold', cls]">{{ label }}</span>
</template>
