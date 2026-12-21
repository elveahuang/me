<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { IonContent, IonPage, IonSpinner } from '@ionic/vue';
import { onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { consumeWechatOAuthState, refreshSession, setToken } from '../api/auth';

const { t } = useI18n();
const router = useRouter();
const errorMessage = ref('');
const syncing = ref(false);
const token = ref<string | null>(null);
/** token 已通过 state 校验、只是会话同步失败时才提供重试；来源不明的回跳只能回登录页重新发起 */
const retryable = ref(false);

/**
 * 只读 URL 片段里的参数。服务端回跳 `<mobile>/wechat-callback#token=<sessionToken>&state=<nonce>`，
 * 用 URLSearchParams 精确取键（裸 `/token=/` 正则会误配 `access_token=` 之类的前缀键）。
 * 此前还兼容 `?token=` 查询串：查询串会进服务端访问日志、referrer 与历史记录，已移除。
 */
function readFragment(key: string): string | null {
    const hash = (window.location.hash || '').replace(/^#/, '');
    const value = new URLSearchParams(hash).get(key);
    return value ? value : null;
}

/**
 * 微信授权回跳页。
 * 服务端回跳地址形如 `<mobile>/wechat-callback#token=<sessionToken>&state=<nonce>`。
 * 先比对回跳的 state 与本机发起登录时记下的 nonce：对不上（缺失、过期、被篡改、非本机发起）就绝不保存 token，
 * 否则任何拿到回跳地址的人都能把一个 token 送进本机登录态（登录 CSRF）。
 * 校验通过才把 token 存进本地（原生壳用 bearer 认证），随后校验会话并进入首页。
 * get-session 可能因瞬时网络抖动失败，故保留 token 并允许重试，而不是直接判定登录失败。
 */
async function sync() {
    // 重试按钮连点保护：并发换会话会让先失败的那次把后一次的成功覆盖成错误条
    if (syncing.value) return;
    errorMessage.value = '';
    syncing.value = true;
    try {
        if (token.value) setToken(token.value);
        // 严格探针：本次必须拿到服务端的明确答复才算登录成功。
        // 走 fetchSession 的缓存降级会在抖动时拿「上一账号的缓存」判成功并跳转，把坏 token 带进已登录界面。
        const session = await refreshSession();
        if (session?.user) {
            router.replace('/home');
        } else {
            errorMessage.value = t('auth.wechatSyncFailed');
        }
    } catch (e) {
        errorMessage.value = extractApiError(e, t('auth.wechatFailed'));
    } finally {
        syncing.value = false;
    }
}

onMounted(() => {
    const tokenValue = readFragment('token');
    const state = readFragment('state');
    // 无论成败都先把 token / state 从地址栏抹掉，避免留在历史记录中
    window.history.replaceState(null, '', window.location.pathname);
    if (!tokenValue) {
        errorMessage.value = t('auth.wechatFailed');
        return;
    }
    // consumeWechatOAuthState 无论成败都会清掉本机记录的 nonce（一次性）
    if (!consumeWechatOAuthState(state)) {
        errorMessage.value = t('auth.wechatStateMismatch');
        return;
    }
    token.value = tokenValue;
    retryable.value = true;
    void sync();
});
</script>

<template>
    <ion-page>
        <ion-content>
            <div class="flex h-full flex-col items-center justify-center p-8 text-center">
                <template v-if="syncing">
                    <ion-spinner name="crescent" class="mb-4" />
                    <p class="app-text-soft text-sm font-medium">{{ t('auth.wechatSyncing') }}</p>
                </template>
                <template v-else-if="errorMessage">
                    <!-- 错误区纵向排列：原先重试按钮、返回登录链接与文案挤在一个横向 flex 里互相压缩 -->
                    <div class="app-bg-danger-soft app-border-danger-soft app-text-danger flex w-full max-w-xs flex-col gap-3 rounded-lg border px-4 py-5">
                        <span class="text-3xl" aria-hidden="true">⚠️</span>
                        <p class="text-sm leading-relaxed font-semibold">{{ errorMessage }}</p>
                        <ion-button v-if="retryable" color="primary" fill="solid" type="button" @click="sync">{{ t('common.retry') }}</ion-button>
                        <router-link
                            to="/login"
                            class="app-bg-surface app-text-strong app-border-line-strong app-hover-text-brand inline-flex w-full items-center justify-center gap-1 rounded-xl border px-4 py-2 text-xs leading-tight font-bold whitespace-nowrap shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-55"
                            >{{ t('auth.backToLogin') }}</router-link
                        >
                    </div>
                </template>
            </div>
        </ion-content>
    </ion-page>
</template>
