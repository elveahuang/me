import { extractApiError, type AttachmentRecord, type AttachmentsResponse, type ChatPart } from '@commons/contract';
import { ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { uploadAttachmentFile, type UploadLabels } from '~/lib/upload';

/** 单条消息允许携带的附件数量上限 */
export const MAX_CHAT_ATTACHMENTS = 5;

/**
 * 聊天附件状态与交互（附件选择器、直接上传、解析为 TanStack AI UIMessage 媒体 parts）。
 *
 * 从 ChatPane.vue 抽出的原因：组件原本同时承担会话加载、提交、滚动、智能体切换与导出，
 * 附件逻辑（含选择器焦点与上传错误处理）独立成块更易维护与复用。
 */
export function useChatAttachments() {
    const { t } = useI18n();
    const uploadLabels: UploadLabels = {
        nameRequired: t('attachments.uploadFileNoName'),
        fileEmpty: t('attachments.uploadFileEmpty'),
        fileTooLarge: (maxMb) => t('attachments.uploadFileTooLarge', { maxMb }),
        mimeTypeNotAllowed: (mimeType) => t('attachments.uploadFileMimeNotAllowed', { mimeType }),
        uploadTimeout: t('attachments.uploadTimeout'),
    };

    /** 待发送的附件（发送成功后清空；失败时保留，避免用户重选） */
    const pendingAttachments = ref<AttachmentRecord[]>([]);
    const attachPickerOpen = ref(false);
    const attachOptions = ref<AttachmentRecord[]>([]);
    const attachLoading = ref(false);
    const attachError = ref('');
    const chatFileInput = ref<HTMLInputElement | null>(null);
    const uploadingInChat = ref(false);

    /**
     * 把待发送附件解析成 TanStack AI 的 image/document content parts。
     *
     * 必须走服务端的 chat-parts 接口而不能直接用附件列表里的 url：
     * 列表返回的是**预签名地址**（默认 1 小时过期），写进消息历史后就成了死链。
     * chat-parts 对私有桶返回稳定的站内路径，公开桶返回公共地址。
     */
    async function resolveChatParts(items: AttachmentRecord[]): Promise<ChatPart[]> {
        if (!items.length) return [];
        try {
            const res = await $fetch<{ parts: ChatPart[] }>('/api/attachments/chat-parts', {
                method: 'POST',
                body: { ids: items.map((a) => a.id) },
            });
            if (res.parts?.length) return res.parts;
        } catch {
            // 接口异常时回退站内路径：虽不如服务端权威，但不会写入会过期的签名地址
        }
        return items.map((item) => {
            const mediaType = item.mimeType || 'application/octet-stream';
            return {
                type: mediaType.startsWith('image/') ? ('image' as const) : ('document' as const),
                source: {
                    type: 'url' as const,
                    value: `/api/attachments/${encodeURIComponent(item.id)}/raw`,
                    mimeType: mediaType,
                },
                metadata: { filename: item.filename, attachmentId: item.id },
            };
        });
    }

    /** 打开附件选择器：拉取最近上传的附件供选择 */
    async function openAttachPicker() {
        attachPickerOpen.value = true;
        attachLoading.value = true;
        attachError.value = '';
        try {
            const res = await $fetch<AttachmentsResponse>('/api/attachments', { query: { pageSize: 25 } });
            attachOptions.value = res.attachments;
        } catch (e) {
            attachError.value = extractApiError(e, t('common.loadFailed'));
        } finally {
            attachLoading.value = false;
        }
    }

    function pickAttachment(item: AttachmentRecord) {
        if (pendingAttachments.value.some((a) => a.id === item.id)) return;
        if (pendingAttachments.value.length >= MAX_CHAT_ATTACHMENTS) {
            attachError.value = t('chat.attachLimit');
            return;
        }
        pendingAttachments.value.push(item);
        attachPickerOpen.value = false;
    }

    function removePending(id: string) {
        pendingAttachments.value = pendingAttachments.value.filter((a) => a.id !== id);
    }

    /** 在聊天里直接选本地文件上传（无需先去附件页） */
    async function onChatFileChange(event: Event) {
        const el = event.target as HTMLInputElement;
        const file = el.files?.[0];
        el.value = '';
        if (!file) return;
        uploadingInChat.value = true;
        attachError.value = '';
        try {
            const created = await uploadAttachmentFile(file, 'chat', uploadLabels);
            if (pendingAttachments.value.length >= MAX_CHAT_ATTACHMENTS) {
                attachError.value = t('chat.attachLimit');
            } else {
                pendingAttachments.value.push(created);
            }
        } catch (e) {
            attachError.value = extractApiError(e, t('common.error'));
        } finally {
            uploadingInChat.value = false;
        }
    }

    function clearPending() {
        pendingAttachments.value = [];
    }

    return {
        pendingAttachments,
        attachPickerOpen,
        attachOptions,
        attachLoading,
        attachError,
        chatFileInput,
        uploadingInChat,
        resolveChatParts,
        openAttachPicker,
        pickAttachment,
        removePending,
        onChatFileChange,
        clearPending,
    };
}
