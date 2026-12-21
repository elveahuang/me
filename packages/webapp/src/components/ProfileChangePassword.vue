<script setup lang="ts">
import { extractApiError } from '@commons/contract';
import { useI18n } from 'vue-i18n';
import { authClient } from '../utils/auth-client';

/**
 * 修改密码（个人中心）：自含触发按钮与弹窗表单。
 *
 * 走 Better Auth 内置的 /api/auth/change-password（需要当前密码，无需服务端新代码）。
 * revokeOtherSessions 固定为 true：改密码的常见动机是凭据疑似泄露，其他设备的旧会话
 * 一并作废；当前会话由服务端在响应里换发 cookie，不受影响。
 */
const { t } = useI18n();

const PASSWORD_MIN_LENGTH = 8;

const open = ref(false);
const currentPassword = ref('');
const newPassword = ref('');
const confirmPassword = ref('');
const submitting = ref(false);
const error = ref('');
/** 成功态在弹窗内呈现：关闭弹窗后提示会随组件卸载丢失，弹窗里给出明确的完成反馈 */
const done = ref(false);

function openModal() {
    currentPassword.value = '';
    newPassword.value = '';
    confirmPassword.value = '';
    error.value = '';
    done.value = false;
    open.value = true;
}

function closeModal() {
    open.value = false;
}

/** better-auth 的错误码 → 本地化文案；其余交给 extractApiError 兜底 */
function describeError(code: string | undefined, e: unknown): string {
    if (code === 'INVALID_PASSWORD') return t('profile.errorInvalidPassword');
    if (code === 'PASSWORD_TOO_SHORT' || code === 'PASSWORD_TOO_LONG') return t('common.passwordMinLength');
    return extractApiError(e, t('common.error'));
}

async function submit() {
    error.value = '';
    // 与 Better Auth 默认的 password.minLength（8）保持一致，服务端还会再校验一次
    if (newPassword.value.length < PASSWORD_MIN_LENGTH) {
        error.value = t('common.passwordMinLength');
        return;
    }
    if (newPassword.value !== confirmPassword.value) {
        error.value = t('common.passwordMismatch');
        return;
    }
    submitting.value = true;
    try {
        const { error: authError } = await authClient.changePassword({
            currentPassword: currentPassword.value,
            newPassword: newPassword.value,
            revokeOtherSessions: true,
        });
        if (authError) {
            error.value = describeError(authError.code, authError);
            return;
        }
        done.value = true;
    } catch (e) {
        error.value = describeError(undefined, e);
    } finally {
        submitting.value = false;
    }
}
</script>

<template>
    <UButton color="neutral" variant="outline" type="button" @click="openModal">{{ t('profile.changePassword') }}</UButton>

    <UModal v-model:open="open" :title="t('profile.changePassword')">
        <template #body>
            <div v-if="done" class="py-4 text-center">
                <div class="app-text-brand text-4xl">✓</div>
                <p class="mt-2 text-sm font-bold">{{ t('profile.passwordChanged') }}</p>
                <UButton color="primary" variant="solid" type="button" class="mt-5" @click="closeModal">{{ t('common.close') }}</UButton>
            </div>

            <form v-else class="space-y-3" @submit.prevent="submit">
                <div>
                    <label class="app-text-soft mb-1 block text-xs font-bold" for="change-password-current">{{ t('profile.currentPassword') }}</label>
                    <UInput size="sm" id="change-password-current" v-model="currentPassword" type="password" required autocomplete="current-password" />
                </div>
                <div>
                    <label class="app-text-soft mb-1 block text-xs font-bold" for="change-password-new">{{ t('profile.newPassword') }}</label>
                    <UInput size="sm" id="change-password-new" v-model="newPassword" type="password" required minlength="8" autocomplete="new-password" />
                </div>
                <div>
                    <label class="app-text-soft mb-1 block text-xs font-bold" for="change-password-confirm">{{ t('profile.confirmNewPassword') }}</label>
                    <UInput
                        size="sm"
                        id="change-password-confirm"
                        v-model="confirmPassword"
                        type="password"
                        required
                        minlength="8"
                        autocomplete="new-password"
                    />
                </div>

                <p v-if="error" class="text-xxs app-text-danger mt-1 leading-normal">{{ error }}</p>
                <p class="text-xxs app-text-faint mt-1 leading-normal">{{ t('profile.revokeOtherHint') }}</p>

                <div class="flex justify-end gap-2 pt-1">
                    <UButton color="neutral" variant="ghost" type="button" @click="closeModal">{{ t('common.cancel') }}</UButton>
                    <UButton color="primary" variant="solid" type="submit" :disabled="submitting">
                        {{ submitting ? t('common.loading') : t('common.save') }}
                    </UButton>
                </div>
            </form>
        </template>
    </UModal>
</template>
