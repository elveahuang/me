import { useOverlay } from '@nuxt/ui/composables/useOverlay';
import ConfirmDialog from '~/components/ConfirmDialog.vue';
import PromptDialog from '~/components/PromptDialog.vue';

export interface ConfirmDialogOptions {
    title?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    tone?: 'primary' | 'danger';
}

export interface PromptDialogOptions {
    title?: string;
    placeholder?: string;
    defaultValue?: string;
    confirmLabel?: string;
    cancelLabel?: string;
}

/**
 * 统一的应用内确认/输入弹窗，替代浏览器原生 confirm()/prompt()。
 * 底层通过 Nuxt UI useOverlay + UModal 渲染，主题、焦点管理、Esc/遮罩关闭与全站一致。
 */
export function useConfirm() {
    const overlay = useOverlay();

    async function confirmDialog(message: string, options: ConfirmDialogOptions = {}): Promise<boolean> {
        const modal = overlay.create(ConfirmDialog, { destroyOnClose: true });
        const result = await modal.open({ open: true, message, ...options });
        return result === true;
    }

    async function promptDialog(message: string, options: PromptDialogOptions = {}): Promise<string | null> {
        const modal = overlay.create(PromptDialog, { destroyOnClose: true });
        const result = await modal.open({ open: true, message, ...options });
        return typeof result === 'string' ? result : null;
    }

    return { confirmDialog, promptDialog };
}
