<script setup lang="ts">
interface Props {
    /** 是否展开抽屉 */
    open: boolean;
    /** 抽屉标题 */
    title?: string;
    /** 面板宽度类，简单表单可留空，字段多的表单传 'sm:max-w-2xl' 等 */
    widthClass?: string;
    /** 展开内容较大时禁止 footer 换行等，保留默认即可 */
    bodyClass?: string;
}

const props = withDefaults(defineProps<Props>(), {
    title: '',
    widthClass: 'sm:max-w-xl',
    bodyClass: '',
});

const emit = defineEmits<{ (e: 'close'): void }>();
</script>

<template>
    <USlideover
        :open="props.open"
        :title="props.title"
        side="right"
        :ui="{ content: props.widthClass, body: props.bodyClass }"
        @update:open="(value: boolean) => !value && emit('close')"
    >
        <template #body>
            <slot />
        </template>
        <template v-if="$slots.footer" #footer>
            <slot name="footer" />
        </template>
    </USlideover>
</template>
