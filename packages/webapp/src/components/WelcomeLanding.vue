<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { Link } from '@tanstack/vue-router';

/**
 * 未登录访客在首页（`/`）看到的平台介绍。
 * 首页对已登录用户是对话主体（HomeChat），这里的 SEO 元信息由 pages/index.vue 统一设置。
 */
const { t } = useI18n();

// 文案全部走 welcome.* 契约键，切语言即时生效；tag 是两端一致的技术徽标词，保留在数据里
const featureDefs = [
    { icon: '🧠', tag: 'Reasoning Stream', titleKey: 'welcome.fReasoningTitle', descKey: 'welcome.fReasoningDesc' },
    { icon: '📚', tag: 'Dual RAG', titleKey: 'welcome.fRagTitle', descKey: 'welcome.fRagDesc' },
    { icon: '🛠️', tag: 'MCP & Skills', titleKey: 'welcome.fToolsTitle', descKey: 'welcome.fToolsDesc' },
    { icon: '💳', tag: 'Quota & Billing', titleKey: 'welcome.fBillingTitle', descKey: 'welcome.fBillingDesc' },
];
</script>

<template>
    <div class="space-y-14 py-6">
        <BulletinBanner position="home" />

        <!-- Hero 主视觉 -->
        <section class="app-border-line app-bg-surface relative overflow-hidden rounded-2xl border p-8 text-center shadow-sm sm:p-14">
            <div class="app-bg-brand-soft-gradient pointer-events-none absolute inset-0 opacity-70" />
            <div class="relative">
                <div
                    class="app-bg-surface-3 app-border-line app-text-soft app-bg-brand-soft app-text-brand-text app-border-brand-soft mx-auto inline-flex items-center gap-1 rounded-full border px-4 py-1.5 text-xs leading-normal font-bold"
                >
                    <span>🚀</span>
                    <span>{{ t('welcome.heroChip') }}</span>
                </div>

                <h1 class="mt-6 text-3xl font-black tracking-tight sm:text-5xl lg:text-6xl">
                    {{ t('welcome.heroTitleA') }}
                    <span class="app-text-brand"> {{ t('welcome.heroTitleB') }} </span>
                </h1>

                <p class="app-text-muted mx-auto mt-4 max-w-2xl text-xs leading-relaxed sm:text-sm">
                    {{ t('welcome.heroDesc') }}
                </p>

                <div class="mt-8 flex flex-wrap items-center justify-center gap-3">
                    <Link
                        to="/login"
                        class="app-bg-brand app-text-on-brand inline-flex items-center justify-center gap-1 rounded-xl border border-transparent px-6 py-3 text-xs leading-tight font-bold whitespace-nowrap shadow-sm transition-colors hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-55 sm:text-sm"
                    >
                        {{ t('nav.login') }} →
                    </Link>
                    <Link
                        to="/register"
                        class="app-bg-surface app-text-strong app-border-line-strong app-hover-text-brand inline-flex items-center justify-center gap-1 rounded-xl border px-5 py-3 text-xs leading-tight font-bold whitespace-nowrap shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-55 sm:text-sm"
                    >
                        {{ t('nav.register') }}
                    </Link>
                    <Link
                        to="/pricing"
                        class="app-bg-brand-soft app-text-brand-text app-border-brand-soft inline-flex items-center justify-center gap-1 rounded-xl border px-4 py-3 text-xs leading-tight font-bold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-55 sm:text-sm"
                    >
                        💎 {{ t('nav.pricing') }}
                    </Link>
                </div>

                <!-- 平台关键指标 -->
                <div class="app-border-line mt-12 grid grid-cols-2 gap-4 border-t pt-8 sm:grid-cols-4">
                    <div>
                        <div class="text-2xl font-black">4+</div>
                        <div class="app-text-faint mt-0.5 text-xs">{{ t('welcome.statModels') }}</div>
                    </div>
                    <div>
                        <div class="app-text-brand text-2xl font-black">100%</div>
                        <div class="app-text-faint mt-0.5 text-xs">{{ t('welcome.statRag') }}</div>
                    </div>
                    <div>
                        <div class="text-2xl font-black">&lt; 10ms</div>
                        <div class="app-text-faint mt-0.5 text-xs">{{ t('welcome.statRateLimit') }}</div>
                    </div>
                    <div>
                        <div class="app-text-soft text-2xl font-black">Web + Native</div>
                        <div class="app-text-faint mt-0.5 text-xs">{{ t('welcome.statCross') }}</div>
                    </div>
                </div>
            </div>
        </section>

        <!-- 四大核心支柱 -->
        <section class="space-y-6">
            <div class="text-center">
                <h2 class="text-2xl font-black tracking-tight">{{ t('welcome.pillarsTitle') }}</h2>
                <p class="app-text-faint mt-1 text-xs">{{ t('welcome.pillarsSubtitle') }}</p>
            </div>

            <div class="grid gap-5 sm:grid-cols-2">
                <UCard :ui="{ body: 'p-0' }" v-for="f in featureDefs" :key="f.tag" class="p-6 transition-all hover:-translate-y-0.5 hover:shadow-md sm:p-7">
                    <div class="flex items-center justify-between">
                        <span class="text-3xl">{{ f.icon }}</span>
                        <UBadge color="neutral" variant="soft" size="xs" class="rounded-full font-mono">{{ f.tag }}</UBadge>
                    </div>
                    <h3 class="mt-4 text-base font-black">{{ t(f.titleKey) }}</h3>
                    <p class="app-text-muted mt-2 text-xs leading-relaxed">{{ t(f.descKey) }}</p>
                </UCard>
            </div>
        </section>
    </div>
</template>
