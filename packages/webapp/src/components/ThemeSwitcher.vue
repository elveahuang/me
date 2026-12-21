<script setup lang="ts">
import { BRAND_PRESETS, MODE_PRESETS, presetText } from '@commons/contract';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

/**
 * 外观设置面板：深浅色三段控件 + 品牌色圆点。
 * panel：完整面板（头部下拉浮层 / 移动端抽屉内使用）
 * compact：仅一行图标按钮（空间紧张的工具栏）
 */
const props = withDefaults(defineProps<{ variant?: 'panel' | 'compact' }>(), { variant: 'panel' });

const { t, locale } = useI18n();
const { brand, mode, setBrand, setMode } = useTheme();

/** 模式图标：与 MODE_PRESETS 的取值一一对应 */
const MODE_ICONS: Record<string, string> = {
    light: 'white-balance-sunny',
    dark: 'moon-waning-crescent',
    system: 'monitor',
};

const modes = computed(() =>
    MODE_PRESETS.map((preset) => ({
        ...preset,
        text: presetText(preset, locale.value),
        icon: MODE_ICONS[preset.value] ?? 'monitor',
    })),
);

const brandLabel = (preset: (typeof BRAND_PRESETS)[number]) => presetText(preset, locale.value);
</script>

<template>
    <!-- 紧凑模式：只显示模式图标，空间受限的工具栏使用 -->
    <div v-if="props.variant === 'compact'" class="flex items-center gap-1">
        <UButton
            color="neutral"
            variant="ghost"
            size="sm"
            square
            v-for="preset in modes"
            :key="preset.value"
            type="button"
            :class="
                mode === preset.value
                    ? 'app-bg-brand-soft app-text-brand-text app-border-brand-soft border'
                    : 'app-text-soft app-hover-bg-surface-3 app-hover-text-strong'
            "
            :title="preset.text"
            :aria-label="preset.text"
            :aria-pressed="mode === preset.value"
            @click="setMode(preset.value)"
        >
            <AppIcon :name="preset.icon" :size="16" />
        </UButton>
    </div>

    <div v-else class="space-y-3">
        <div>
            <p class="text-xxs app-text-faint px-0 pt-2 pb-1 font-bold tracking-wider uppercase">{{ t('common.theme') }}</p>
            <!-- 三段控件走 aria-pressed 按钮语义，分组用 role=group 补标签 -->
            <div
                class="app-border-line app-bg-surface-2 inline-flex w-full items-center gap-0.5 rounded-lg border p-0.5"
                role="group"
                :aria-label="t('common.theme')"
            >
                <button
                    v-for="preset in modes"
                    :key="preset.value"
                    type="button"
                    class="text-xxs app-text-muted flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1 font-bold transition-colors"
                    :class="mode === preset.value ? 'app-bg-brand-soft app-text-brand-text font-bold' : ''"
                    :aria-pressed="mode === preset.value"
                    @click="setMode(preset.value)"
                >
                    <AppIcon :name="preset.icon" :size="15" />
                    <span>{{ preset.text }}</span>
                </button>
            </div>
        </div>

        <div>
            <p class="text-xxs app-text-faint px-0 pt-2 pb-1 font-bold tracking-wider uppercase">{{ t('profile.themeColor') }}</p>
            <div class="flex items-center gap-2 px-1 py-1">
                <button
                    v-for="preset in BRAND_PRESETS"
                    :key="preset.value"
                    type="button"
                    class="h-[1.15rem] w-[1.15rem] cursor-pointer rounded-full border-2 border-transparent transition-transform hover:scale-110 data-[active=true]:border-[var(--app-text-color)]"
                    :data-active="brand === preset.value"
                    :style="{ backgroundColor: preset.swatch }"
                    :title="brandLabel(preset)"
                    :aria-label="brandLabel(preset)"
                    :aria-pressed="brand === preset.value"
                    @click="setBrand(preset.value)"
                />
            </div>
        </div>
    </div>
</template>
