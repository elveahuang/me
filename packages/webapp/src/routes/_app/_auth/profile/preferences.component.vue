<script setup lang="ts">
import { BRAND_PRESETS, MODE_PRESETS, presetText as localePresetText, type PresetItem } from '@commons/contract';
import { useI18n } from 'vue-i18n';

const { t, locale } = useI18n();
const { setLocale } = useAppLocale();
const { brand, mode, setBrand, setMode } = useTheme();

/** 契约预置项的中英文选取规则收敛在契约的 presetText */
const presetText = (item: PresetItem) => localePresetText(item, locale.value);

function handleLocaleChange(e: Event) {
    const target = e.target as HTMLSelectElement;
    setLocale(target.value as 'zh-CN' | 'en-US');
}
</script>

<template>
    <UCard :ui="{ body: 'p-0' }" class="p-6">
        <h2 class="text-base font-black">{{ t('profile.preferences') }}</h2>
        <p class="app-text-faint mt-0.5 text-xs">{{ t('profile.preferencesHint') }}</p>

        <div class="mt-5 space-y-4">
            <!-- 深浅色 -->
            <div class="app-border-line app-bg-surface-2 flex items-center justify-between rounded-xl border p-4">
                <div>
                    <p class="text-xs font-bold">{{ t('profile.appearance') }}</p>
                    <p class="app-text-faint mt-0.5 text-xs">{{ t('profile.appearanceHint') }}</p>
                </div>
                <div class="flex items-center gap-1">
                    <button
                        v-for="option in MODE_PRESETS"
                        :key="option.value"
                        type="button"
                        class="rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors"
                        :class="mode === option.value ? 'app-bg-brand' : 'app-text-muted app-hover-text-strong'"
                        :title="presetText(option)"
                        :aria-label="presetText(option)"
                        @click="setMode(option.value)"
                    >
                        {{ option.icon }}
                    </button>
                </div>
            </div>

            <!-- 品牌色 -->
            <div class="app-border-line app-bg-surface-2 flex items-center justify-between rounded-xl border p-4">
                <div>
                    <p class="text-xs font-bold">{{ t('profile.themeColor') }}</p>
                    <p class="app-text-faint mt-0.5 text-xs">{{ t('profile.themeColorHint') }}</p>
                </div>
                <div class="flex items-center gap-2">
                    <button
                        v-for="preset in BRAND_PRESETS"
                        :key="preset.value"
                        type="button"
                        class="h-[1.15rem] w-[1.15rem] cursor-pointer rounded-full border-2 border-transparent transition-transform hover:scale-110 data-[active=true]:border-[var(--app-text-color)]"
                        :data-active="brand === preset.value"
                        :style="{ backgroundColor: preset.swatch }"
                        :title="presetText(preset)"
                        :aria-label="presetText(preset)"
                        @click="setBrand(preset.value)"
                    />
                </div>
            </div>

            <!-- 语言 -->
            <div class="app-border-line app-bg-surface-2 flex items-center justify-between rounded-xl border p-4">
                <div>
                    <p class="text-xs font-bold">{{ t('profile.languageSelect') }}</p>
                    <p class="app-text-faint mt-0.5 text-xs">{{ t('profile.languageOptions') }}</p>
                </div>
                <select
                    :value="locale"
                    class="app-border-line app-bg-surface app-text-strong w-auto rounded-md border px-3 py-1.5 text-xs font-bold transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                    :aria-label="t('profile.languageSelect')"
                    @change="handleLocaleChange"
                >
                    <option value="zh-CN">简体中文</option>
                    <option value="en-US">English</option>
                </select>
            </div>
        </div>

        <div class="app-border-line app-text-faint mt-6 flex items-center justify-between border-t pt-4 text-xs">
            <span>ME Agent Platform</span>
            <span>v26.4.0</span>
        </div>
    </UCard>
</template>
