<script setup lang="ts">
import { formatDate, quotaUsedPercent } from '@commons/contract';
import { useI18n } from 'vue-i18n';

const { t } = useI18n();
const { me } = useProfileData();

const membership = computed(() => me.value?.membership ?? null);
const stats = computed(() => me.value?.stats);
const quotaPercent = computed(() => quotaUsedPercent(membership.value?.usedToday, membership.value?.chatQuotaPerDay));
</script>

<template>
    <div class="space-y-6">
        <div class="grid grid-cols-2 gap-4 sm:grid-cols-3">
            <div class="app-card p-5">
                <div class="app-text-faint flex items-center justify-between text-xs font-medium">
                    <span>{{ t('nav.conversations') }}</span>
                    <AppIcon name="chat-outline" :size="16" />
                </div>
                <div class="mt-2 text-2xl font-black">{{ stats?.totalConversations ?? 0 }}</div>
            </div>
            <div class="app-card p-5">
                <div class="app-text-faint flex items-center justify-between text-xs font-medium">
                    <span>{{ t('billing.usedToday') }}</span>
                    <AppIcon name="lightning-bolt-outline" :size="16" />
                </div>
                <div class="mt-2 text-2xl font-black">{{ membership?.usedToday ?? 0 }}</div>
            </div>
            <div class="app-card p-5">
                <div class="app-text-faint flex items-center justify-between text-xs font-medium">
                    <span>{{ t('profile.memberLevel') }}</span>
                    <AppIcon name="crown-outline" :size="16" />
                </div>
                <div class="mt-2 truncate text-base font-black">{{ membership?.plan?.name || t('billing.freePlan') }}</div>
            </div>
        </div>

        <!-- 额度卡片 -->
        <div class="app-card p-6">
            <div>
                <h2 class="text-base font-black">{{ t('profile.quotaUsage') }}</h2>
                <p class="app-text-faint mt-0.5 text-xs">{{ t('billing.subtitle') }}</p>

                <div class="app-panel mt-5 p-4">
                    <div class="app-text-soft flex items-center justify-between text-xs font-semibold">
                        <span>{{ t('billing.usedToday') }}</span>
                        <span>
                            {{ membership?.usedToday ?? 0 }} /
                            {{ membership?.chatQuotaPerDay === null ? t('billing.unlimited') : `${membership?.chatQuotaPerDay ?? 0}` }}
                        </span>
                    </div>
                    <div class="app-progress mt-2.5">
                        <div
                            class="h-full rounded-full transition-all duration-500"
                            :style="{
                                width: `${quotaPercent}%`,
                                backgroundColor:
                                    quotaPercent >= 90
                                        ? 'var(--app-error-color)'
                                        : quotaPercent >= 70
                                          ? 'var(--app-warning-color)'
                                          : 'var(--app-primary-color)',
                            }"
                        />
                    </div>
                </div>
            </div>

            <div class="app-border-line mt-6 flex items-center justify-between border-t pt-4 text-xs">
                <span class="app-text-faint">{{ t('billing.expiresAt') }}:</span>
                <span class="font-bold">
                    {{ membership?.expiresAt ? formatDate(membership.expiresAt) : t('billing.unlimited') }}
                </span>
            </div>
        </div>
    </div>
</template>
