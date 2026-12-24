<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery } from '@tanstack/vue-query';
import { IonContent, IonInput } from '@ionic/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { api, apiUrl, authClient, createWechatOAuthState, invalidateSessionCache, saveWechatOAuthState } from '../api/auth';
import { queryClient } from '../lib/query-client';
import { resolveMobileRedirectPath } from '../utils/nav-link';
import PageShell from './PageShell.vue';

const { t } = useI18n();
const router = useRouter();
const route = useRoute();

/** 守卫在「会话探针失败而非确定未登录」时带来 network=1：提示网络问题，别让人误以为被登出 */
const networkKick = computed(() => route.query.network === '1');
/** 被守卫拦截前想去的站内路径（只认白名单内的移动端路由）：登录成功后原路送回，否则回首页 */
const redirectTarget = computed(() => resolveMobileRedirectPath(route.query.redirect) ?? '/home');
/** 跳去注册页时把 redirect 透传过去：注册即登录，同样应回到原目标 */
const registerLink = computed(() => {
    const redirect = resolveMobileRedirectPath(route.query.redirect);
    return redirect ? { path: '/register', query: { redirect } } : { path: '/register' };
});

const email = ref('');
const password = ref('');
const error = ref('');
const loading = ref(false);
const wechatQuery = useQuery({
    queryKey: queryKeys.wechatStatus('mobile'),
    queryFn: async ({ signal }) => {
        try {
            return await api<{ enabled: boolean; redirectUrl?: string | null }>('/api/auth/wechat/status?client=mobile', { signal });
        } catch {
            return { enabled: false };
        }
    },
    staleTime: 5 * 60_000,
});
const wechat = computed(() => wechatQuery.data.value ?? { enabled: false });

async function submit() {
    // 早退护栏：按钮的 disabled 要到下一帧才生效，回车提交与快速连点都可能在 loading 置位前再进来一次
    if (loading.value) return;
    error.value = '';
    loading.value = true;
    let err: unknown;
    try {
        ({ error: err } = await authClient.signIn.email({ email: email.value, password: password.value }));
    } catch (e) {
        // 网络/运行时异常若抛出，不复位 loading 会让登录按钮永久停在加载态
        err = e;
    } finally {
        loading.value = false;
    }
    if (err) {
        error.value = extractApiError(err, t('common.error'));
        return;
    }
    // 认证状态已变：作废 TTL 窗口内可能存在的「未登录」确定结论，否则守卫会把刚登录的用户踢回登录页
    invalidateSessionCache();
    queryClient.clear();
    router.replace(redirectTarget.value);
}

function loginWithWechat() {
    if (!wechat.value.redirectUrl) {
        error.value = t('auth.wechatNoRedirect');
        return;
    }
    let state: string;
    try {
        state = createWechatOAuthState();
    } catch {
        // 当前环境拿不到加密随机数：不带 nonce 发起会被回调页判为来源不明，不如当场提示
        error.value = t('auth.wechatFailed');
        return;
    }
    // 客户端 nonce 随授权请求带给服务端，回跳地址片段里原样带回；回调页只接受与本地记录一致的 state
    saveWechatOAuthState(state);
    // 原生壳下 VITE_API_BASE 指向远端后端，相对地址会落到 capacitor://localhost 而 404，需用 apiUrl 拼接
    window.location.href = apiUrl(`/api/auth/wechat?client=mobile&redirect=${encodeURIComponent(wechat.value.redirectUrl)}&state=${state}`);
}
</script>

<template>
    <PageShell>
        <ion-content>
            <div class="flex min-h-full flex-col justify-center p-5">
                <p
                    v-if="networkKick"
                    class="app-bg-warning-soft app-border-warning-soft app-text-warning mb-4 flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed"
                >
                    {{ t('auth.networkKickHint') }}
                </p>
                <div class="app-border-line app-bg-surface overflow-hidden rounded-2xl border shadow-sm">
                    <div class="app-bg-brand-gradient px-6 py-6 text-center">
                        <div class="app-on-brand-tile mx-auto flex h-12 w-12 items-center justify-center rounded-2xl text-lg font-black">ME</div>
                        <h1 class="mt-3 text-lg font-black">{{ t('nav.login') }}</h1>
                        <p class="mt-1 text-xs opacity-85">{{ t('auth.welcomeBack', { app: t('common.appName') }) }}</p>
                    </div>

                    <form class="space-y-3.5 p-6" @submit.prevent="submit">
                        <ion-input v-model="email" :label="t('auth.email')" label-placement="floating" type="email" required autocomplete="email" />
                        <ion-input
                            v-model="password"
                            :label="t('auth.password')"
                            label-placement="floating"
                            type="password"
                            required
                            autocomplete="current-password"
                        />

                        <p
                            v-if="error"
                            class="app-bg-danger-soft app-border-danger-soft app-text-danger flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed"
                        >
                            {{ error }}
                        </p>

                        <ion-button color="primary" fill="solid" type="submit" expand="block" :disabled="loading" class="py-3">
                            {{ loading ? t('common.loading') : t('nav.login') }}
                        </ion-button>
                    </form>
                </div>

                <ion-button color="medium" fill="outline" v-if="wechat.enabled" type="button" class="mt-4 py-3!" @click="loginWithWechat">
                    <span>💬</span>
                    <span>{{ t('auth.wechatLogin') }}</span>
                </ion-button>

                <p class="app-text-muted mt-5 text-center text-xs">
                    {{ t('auth.noAccount') }}
                    <router-link :to="registerLink" class="app-text-brand cursor-pointer font-semibold hover:underline">{{ t('nav.register') }}</router-link>
                </p>
            </div>
        </ion-content>
    </PageShell>
</template>
