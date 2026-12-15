import { redirect } from '@tanstack/vue-router';
import { resolveClientSession } from './app-state';

/** 原 middleware/auth.ts：只有明确 401/403 才跳登录页；抖动/5xx 放行。 */
export async function requireAuth(href: string) {
    const outcome = await resolveClientSession();
    if (outcome.status !== 'anonymous') return;
    throw redirect({ href: `/login?redirect=${encodeURIComponent(href)}`, replace: true });
}

/** 原 middleware/admin.ts：未登录跳登录，非管理员回首页，瞬时故障放行。 */
export async function requireAdmin(href: string) {
    const outcome = await resolveClientSession();
    if (outcome.status === 'error') return;
    if (outcome.status === 'anonymous') {
        throw redirect({ href: `/login?redirect=${encodeURIComponent(href)}`, replace: true });
    }
    if (outcome.session.user.role !== 'admin') {
        throw redirect({ href: '/', replace: true });
    }
}

/** 原 middleware/guest.ts：只有确定已登录才踢回首页，抖动/5xx 留在登录页。 */
export async function requireGuest() {
    const outcome = await resolveClientSession();
    if (outcome.status === 'signed-in') {
        throw redirect({ href: '/', replace: true });
    }
}
