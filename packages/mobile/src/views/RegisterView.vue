<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { IonContent, IonHeader, IonInput, IonTitle, IonToolbar } from '@ionic/vue';
import { computed, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import { authClient, invalidateSessionCache } from '../api/auth';
import { useTheme } from '../composables/useTheme';
import { queryClient } from '../lib/query-client';
import { resolveMobileRedirectPath } from '../utils/nav-link';
import PageShell from './PageShell.vue';

const { t } = useI18n();
const { toggleMode } = useTheme();
const router = useRouter();
const route = useRoute();

/** 注册即登录：守卫带来的 ?redirect=（只认白名单内的移动端路由）在注册成功后原路送回，否则回首页 */
const redirectTarget = computed(() => resolveMobileRedirectPath(route.query.redirect) ?? '/home');
/** 跳回登录页时把 redirect 透传过去 */
const loginLink = computed(() => {
    const redirect = resolveMobileRedirectPath(route.query.redirect);
    return redirect ? { path: '/login', query: { redirect } } : { path: '/login' };
});

const name = ref('');
const email = ref('');
const password = ref('');
const error = ref('');
const loading = ref(false);

async function submit() {
    // 早退护栏：按钮的 disabled 要到下一帧才生效，回车提交与快速连点都可能在 loading 置位前再进来一次
    if (loading.value) return;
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
        // 抛出的网络异常若不复位，注册按钮会永久停在加载态
        err = e;
    } finally {
        loading.value = false;
    }
    if (err) {
        error.value = extractApiError(err, t('common.error'));
        return;
    }
    // 注册即登录：作废 TTL 窗口内的「未登录」确定结论，避免守卫把刚注册的用户踢回登录页
    invalidateSessionCache();
    queryClient.clear();
    router.replace(redirectTarget.value);
}
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-title class="text-sm font-black">{{ t('nav.register') }}</ion-title>
                <ion-button
                    slot="end"
                    color="medium"
                    fill="clear"
                    type="button"
                    class="mr-1 px-2.5"
                    :title="t('chat.toggleTheme')"
                    :aria-label="t('chat.toggleTheme')"
                    @click="toggleMode"
                >
                    🌓
                </ion-button>
            </ion-toolbar>
        </ion-header>

        <ion-content>
            <div class="flex min-h-full flex-col justify-center p-5">
                <div class="app-border-line app-bg-surface overflow-hidden rounded-2xl border shadow-sm">
                    <div class="app-bg-brand-gradient px-6 py-6 text-center">
                        <div class="app-on-brand-tile mx-auto flex h-12 w-12 items-center justify-center rounded-2xl text-lg font-black">ME</div>
                        <h1 class="mt-3 text-lg font-black">{{ t('nav.register') }}</h1>
                        <p class="mt-1 text-xs opacity-85">{{ t('auth.registerHint') }}</p>
                    </div>

                    <form class="space-y-3.5 p-6" @submit.prevent="submit">
                        <ion-input v-model="name" :label="t('auth.name')" label-placement="floating" type="text" required autocomplete="nickname" />
                        <ion-input v-model="email" :label="t('auth.email')" label-placement="floating" type="email" required autocomplete="email" />
                        <ion-input
                            v-model="password"
                            :label="t('auth.passwordMin')"
                            label-placement="floating"
                            type="password"
                            required
                            :minlength="8"
                            autocomplete="new-password"
                        />

                        <p
                            v-if="error"
                            class="app-bg-danger-soft app-border-danger-soft app-text-danger flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed"
                        >
                            {{ error }}
                        </p>

                        <ion-button color="primary" fill="solid" type="submit" expand="block" :disabled="loading" class="py-3">
                            {{ loading ? t('common.loading') : t('nav.register') }}
                        </ion-button>
                    </form>
                </div>

                <p class="app-text-muted mt-5 text-center text-xs">
                    {{ t('auth.hasAccount') }}
                    <router-link :to="loginLink" class="app-text-brand cursor-pointer font-semibold hover:underline">{{ t('nav.login') }}</router-link>
                </p>
            </div>
        </ion-content>
    </PageShell>
</template>
