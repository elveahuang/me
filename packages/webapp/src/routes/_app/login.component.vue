<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { useQuery, useQueryClient } from '@tanstack/vue-query';
import { useI18n } from 'vue-i18n';
import { authClient } from '~/utils/auth-client';
import { invalidateSessionCache, useSession } from '~/lib/app-state';
import { wechatStatusQueryOptions } from '~/lib/queries';
import { Link, useLocation, useNavigate } from '@tanstack/vue-router';

const { t } = useI18n();
const { load: loadSession } = useSession();
const queryClient = useQueryClient();
const wechatQuery = useQuery(wechatStatusQueryOptions());
const wechatEnabled = computed(() => wechatQuery.data.value?.enabled ?? false);

const email = ref('');
const password = ref('');
const error = ref('');
const loading = ref(false);
const location = useLocation();
const navigate = useNavigate();

/** 只接受站内相对路径，拒绝 //host 与 /\host 这类可跳外域的写法 */
function safeRedirect(target: unknown, fallback = '/'): string {
    if (typeof target !== 'string') return fallback;
    if (target.startsWith('/') && !target.startsWith('//') && !target.startsWith('/\\')) return target;
    return fallback;
}

async function submit() {
    error.value = '';
    loading.value = true;
    let err: unknown;
    try {
        ({ error: err } = await authClient.signIn.email({ email: email.value, password: password.value }));
    } catch (e) {
        // 网络/运行时异常也要复位 loading，否则提交按钮永久停在加载态
        err = e;
    } finally {
        loading.value = false;
    }
    if (err) {
        error.value = extractApiError(err, t('common.error'));
        return;
    }
    // 登录接口只回写 cookie，但布局里的 session 是应用级共享状态（initial sessionLoaded=true），
    // 不强制重拉一次会让跳转后的页面仍按未登录渲染，直到整页刷新。
    // 先作废会话探测缓存：守卫在登录前得出的结论与切换前就在途的探测都不能被新会话沿用
    invalidateSessionCache();
    queryClient.clear();
    await loadSession(true);
    await navigate({ to: safeRedirect((location.value.search as Record<string, unknown>).redirect) });
}

function loginWithWechat() {
    // 与服务端 wechat.get 的 UA 门同口径，但提前到就地提示：非微信浏览器跳过去只会
    // 整页落在 /api/auth/wechat 的错误响应上、丢失登录页上下文（在微信内打开时不受影响）
    if (!/MicroMessenger/i.test(navigator.userAgent)) {
        error.value = t('auth.wechatBrowserOnly');
        return;
    }
    const redirect = encodeURIComponent(safeRedirect((location.value.search as Record<string, unknown>).redirect));
    window.location.href = `/api/auth/wechat?redirect=${redirect}`;
}
</script>

<template>
    <div class="mx-auto mt-10 w-full max-w-md">
        <UCard :ui="{ body: 'p-0' }" class="overflow-hidden">
            <!-- 顶部品牌区 -->
            <div class="app-bg-brand-gradient px-8 py-7 text-center">
                <div class="app-on-brand-tile mx-auto flex h-12 w-12 items-center justify-center rounded-2xl text-xl font-black backdrop-blur-sm">ME</div>
                <h1 class="mt-3 text-xl font-black">{{ t('nav.login') }}</h1>
                <p class="mt-1 text-xs opacity-85">{{ t('auth.welcomeBack', { app: t('common.appName') }) }}</p>
            </div>

            <div class="p-8">
                <form class="space-y-4" @submit.prevent="submit">
                    <div>
                        <label for="login-email" class="app-text-soft mb-1.5 block text-xs font-bold">{{ t('profile.email') }}</label>
                        <UInput size="sm" id="login-email" v-model="email" type="email" required autocomplete="email" placeholder="you@example.com" />
                    </div>
                    <div>
                        <label for="login-password" class="app-text-soft mb-1.5 block text-xs font-bold">{{ t('auth.password') }}</label>
                        <UInput
                            size="sm"
                            id="login-password"
                            v-model="password"
                            type="password"
                            required
                            autocomplete="current-password"
                            placeholder="••••••••"
                        />
                    </div>

                    <UAlert color="error" variant="soft" v-if="error"
                        ><template #description>{{ error }}</template></UAlert
                    >

                    <UButton color="primary" variant="solid" type="submit" :disabled="loading" class="py-3">
                        {{ loading ? t('common.loading') : t('nav.login') }}
                    </UButton>
                </form>

                <div v-if="wechatEnabled" class="mt-6">
                    <div class="relative my-4">
                        <div class="absolute inset-0 flex items-center"><div class="app-border-line w-full border-t" /></div>
                        <div class="app-text-xxs relative flex justify-center uppercase">
                            <span class="app-text-faint app-bg-surface px-2">{{ t('auth.orDivider') }}</span>
                        </div>
                    </div>
                    <UButton color="neutral" variant="outline" type="button" class="py-3" @click="loginWithWechat">
                        <span>💬</span>
                        <span>{{ t('auth.wechatLogin') }}</span>
                    </UButton>
                </div>

                <p class="app-text-muted mt-6 text-center text-xs">
                    {{ t('auth.noAccount') }}
                    <Link to="/register" class="app-text-brand cursor-pointer font-semibold hover:underline">{{ t('nav.register') }}</Link>
                </p>
            </div>
        </UCard>
    </div>
</template>
