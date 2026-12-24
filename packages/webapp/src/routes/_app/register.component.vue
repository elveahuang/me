<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { authClient } from '~/utils/auth-client';
import { invalidateSessionCache, useSession } from '~/lib/app-state';
import { Link, useNavigate } from '@tanstack/vue-router';

const { t } = useI18n();
const { load: loadSession } = useSession();
const queryClient = useQueryClient();
const navigate = useNavigate();

const name = ref('');
const email = ref('');
const password = ref('');
const error = ref('');
const loading = ref(false);

async function submit() {
    error.value = '';
    loading.value = true;
    let err: unknown;
    try {
        ({ error: err } = await authClient.signUp.email({
            name: name.value,
            email: email.value,
            password: password.value,
        }));
    } catch (e) {
        // 抛出的网络异常若不复位，提交按钮会永久停在加载态
        err = e;
    } finally {
        loading.value = false;
    }
    if (err) {
        error.value = extractApiError(err, t('common.error'));
        return;
    }
    // 同登录页：注册成功后强制同步应用级会话状态，避免首页仍按未登录渲染
    invalidateSessionCache();
    queryClient.clear();
    await loadSession(true);
    await navigate({ to: '/' });
}
</script>

<template>
    <div class="mx-auto mt-10 w-full max-w-md">
        <UCard :ui="{ body: 'p-0' }" class="overflow-hidden">
            <div class="app-bg-brand-gradient px-8 py-7 text-center">
                <div class="app-on-brand-tile mx-auto flex h-12 w-12 items-center justify-center rounded-2xl text-xl font-black backdrop-blur-sm">ME</div>
                <h1 class="mt-3 text-xl font-black">{{ t('nav.register') }}</h1>
                <p class="mt-1 text-xs opacity-85">{{ t('auth.registerSlogan') }}</p>
            </div>

            <div class="p-8">
                <form class="space-y-4" @submit.prevent="submit">
                    <div>
                        <label for="register-name" class="app-text-soft mb-1.5 block text-xs font-bold">{{ t('auth.nickname') }}</label>
                        <UInput
                            size="sm"
                            id="register-name"
                            v-model="name"
                            type="text"
                            required
                            autocomplete="nickname"
                            :placeholder="t('auth.nicknamePlaceholder')"
                        />
                    </div>
                    <div>
                        <label for="register-email" class="app-text-soft mb-1.5 block text-xs font-bold">{{ t('profile.email') }}</label>
                        <UInput size="sm" id="register-email" v-model="email" type="email" required autocomplete="email" placeholder="you@example.com" />
                    </div>
                    <div>
                        <label for="register-password" class="app-text-soft mb-1.5 block text-xs font-bold">{{ t('auth.passwordMin8') }}</label>
                        <UInput
                            size="sm"
                            id="register-password"
                            v-model="password"
                            type="password"
                            required
                            minlength="8"
                            autocomplete="new-password"
                            placeholder="••••••••"
                        />
                    </div>

                    <UAlert color="error" variant="soft" v-if="error"
                        ><template #description>{{ error }}</template></UAlert
                    >

                    <UButton color="primary" variant="solid" type="submit" :disabled="loading" class="py-3">
                        {{ loading ? t('common.loading') : t('nav.register') }}
                    </UButton>
                </form>

                <p class="app-text-muted mt-6 text-center text-xs">
                    {{ t('auth.haveAccount') }}
                    <Link to="/login" class="app-text-brand cursor-pointer font-semibold hover:underline">{{ t('nav.login') }}</Link>
                </p>
            </div>
        </UCard>
    </div>
</template>
