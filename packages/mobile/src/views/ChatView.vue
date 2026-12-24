<script setup lang="ts">
import { Markdown } from '@comark/vue';
import { extractApiError, extractPlainText, formatBytes, isImeEnter, type AgentSummary, type AttachmentRecord } from '@commons/contract';
import { chatMarkdownComponents, createJsonRenderPlugin, secureMarkdownPlugins } from '@commons/markdown';
import { IonBackButton, IonButtons, IonContent, IonHeader, IonModal, IonTitle, IonToolbar } from '@ionic/vue';
import type { UIMessage } from 'ai/ui';
import { useQuery } from '@tanstack/vue-query';
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRoute, useRouter } from 'vue-router';
import BulletinBanner from '../components/BulletinBanner.vue';
import ChatAgentPickerModal from '../components/ChatAgentPickerModal.vue';
import ChatAttachmentModal from '../components/ChatAttachmentModal.vue';
import ChatHistoryModal from '../components/ChatHistoryModal.vue';
import { useDialog } from '../composables/useDialog';
import { useMobileChat } from '../composables/useMobileChat';
import { useTheme } from '../composables/useTheme';
import { isNativeShell, pickFiles, uploadAttachment } from '../composables/useUpload';
import { agentsListQueryOptions, attachmentsListQueryOptions } from '../lib/queries';
import { safeExternalUrl } from '../utils/nav-link';
import PageShell from './PageShell.vue';

const { t, locale } = useI18n();
const { toggleMode } = useTheme();
const { confirmDialog, promptDialog, toast } = useDialog();
const route = useRoute();
const router = useRouter();
// /chat/A → /chat/B 的 SPA 跳转复用本组件（setup 不重跑），agentId 必须是响应式的
const agentId = ref(route.params.agentId as string);

const convModalOpen = ref(false);
const agentModalOpen = ref(false);
const attachPickerOpen = ref(false);
const previewImage = ref('');

/** IonContent 实例（scrollToBottom 方法由 Ionic 组件提供） */
interface IonContentHandle {
    $el?: { scrollToBottom?: (duration?: number) => void };
    scrollToBottom?: (duration?: number) => void;
}
const contentRef = ref<IonContentHandle | null>(null);
const showScrollBottom = ref(false);
const hasNewMessage = ref(false);

function scrollToBottom() {
    const handle = contentRef.value;
    const scrollToBottomFn = handle?.$el?.scrollToBottom ?? handle?.scrollToBottom;
    if (scrollToBottomFn) scrollToBottomFn.call(handle?.$el ?? handle, 300);
    showScrollBottom.value = false;
    hasNewMessage.value = false;
}

const {
    agentInfo,
    chat,
    input,
    conversations,
    pendingAttachments,
    sending,
    loadError,
    segments,
    isQuotaExceeded,
    errorText,
    mediaUrl,
    isMediaFailed,
    markMediaFailed,
    initForAgent,
    switchConversation,
    resetToDraft,
    deleteConv,
    renameConv,
    handleSubmit,
    handleRegenerate,
    copyConversationMarkdown,
    isUnmounted,
    currentToken,
} = useMobileChat({
    agentId,
    t,
    locale,
    confirmDialog,
    promptDialog,
    toast,
    onAfterSend: () => nextTick(() => scrollToBottom()),
    onCloseHistoryModal: () => {
        convModalOpen.value = false;
    },
});

const plugins = secureMarkdownPlugins(createJsonRenderPlugin());
const starterPrompts = computed(() => [t('chat.starterPrompts.0'), t('chat.starterPrompts.1'), t('chat.starterPrompts.2')]);
const pendingAttachmentIds = computed(() => pendingAttachments.value.map((a) => a.id));

/** 可切换智能体列表（Query 缓存与去重，打开选择器时才启用） */
const agentsQuery = useQuery(agentsListQueryOptions());
const agents = computed<AgentSummary[]>(() => (agentsQuery.isError.value ? [] : (agentsQuery.data.value ?? [])));
const agentsLoading = computed(() => agentsQuery.isFetching.value);
const agentsError = computed(() => (agentsQuery.error.value ? extractApiError(agentsQuery.error.value, t('common.error')) : ''));
const switchable = computed(() => agents.value.length > 1);

/** 打开智能体选择器：Query 缓存命中则无需重复请求 */
function openAgentPicker() {
    agentModalOpen.value = true;
    if (!agents.value.length && !agentsLoading.value) void agentsQuery.refetch();
}

function selectAgent(id: string) {
    agentModalOpen.value = false;
    if (id === agentId.value) return;
    void router.replace({ name: 'Chat', params: { agentId: id } });
}

/** 附件选择与上传状态（选择器打开后才拉取最近附件） */
const attachPickerQuery = useQuery(() =>
    attachmentsListQueryOptions(
        {
            page: 1,
            pageSize: 25,
        },
        attachPickerOpen.value,
    ),
);
const attachOptions = computed<AttachmentRecord[]>(() => attachPickerQuery.data.value?.attachments ?? []);
const attachLoading = computed(() => attachPickerQuery.isFetching.value);
/** 附件选择器错误提示：Query 请求错误与本地动作错误（上限/上传）分开 */
const attachActionError = ref('');
const attachError = computed(
    () => attachActionError.value || (attachPickerQuery.error.value ? extractApiError(attachPickerQuery.error.value, t('common.error')) : ''),
);
const attachUploading = ref(false);
const nativeShell = isNativeShell();

async function attachFromDevice(source: 'file' | 'photo') {
    if (pendingAttachments.value.length >= 5) {
        loadError.value = t('chat.attachLimit');
        return;
    }
    attachActionError.value = '';
    const token = currentToken();
    try {
        const picked = source === 'photo' ? await pickFiles({ source: 'photo', accept: 'image/*' }) : await pickFiles({ accept: '*/*' });
        const file = picked[0];
        if (!file) return;
        attachUploading.value = true;
        const created = await uploadAttachment(file, 'chat');
        if (isUnmounted() || token !== currentToken()) return;
        pendingAttachments.value.push(created);
    } catch (e) {
        if (isUnmounted() || token !== currentToken()) return;
        loadError.value = extractApiError(e, t('common.error'));
    } finally {
        attachUploading.value = false;
    }
}

function removePendingAttachment(id: string) {
    pendingAttachments.value = pendingAttachments.value.filter((a) => a.id !== id);
}

function openAttachPicker() {
    attachActionError.value = '';
    attachPickerOpen.value = true;
    void attachPickerQuery.refetch();
}

function pickAttachment(item: AttachmentRecord) {
    if (pendingAttachments.value.some((a) => a.id === item.id)) {
        attachPickerOpen.value = false;
        return;
    }
    if (pendingAttachments.value.length >= 5) {
        attachPickerOpen.value = false;
        return;
    }
    pendingAttachments.value.push(item);
    attachPickerOpen.value = false;
}

/** 复制单条消息反馈 */
const copiedId = ref<string | null>(null);
const copyFailedId = ref<string | null>(null);
let copiedTimer: ReturnType<typeof setTimeout> | null = null;
onUnmounted(() => {
    if (copiedTimer) clearTimeout(copiedTimer);
});

function flashCopy(id: string, ok: boolean) {
    copiedId.value = ok ? id : null;
    copyFailedId.value = ok ? null : id;
    if (copiedTimer) clearTimeout(copiedTimer);
    copiedTimer = setTimeout(() => {
        copiedId.value = null;
        copyFailedId.value = null;
    }, 1800);
}

async function copyMessage(m: UIMessage) {
    const content = extractPlainText(m.parts);
    if (!content) return;
    try {
        await navigator.clipboard.writeText(content);
        if (isUnmounted()) return;
        flashCopy(m.id, true);
    } catch {
        if (isUnmounted()) return;
        flashCopy(m.id, false);
    }
}

function onScroll(event: Event) {
    const detail = (event as CustomEvent<{ scrollTop?: unknown }>).detail;
    if (detail && typeof detail.scrollTop === 'number') {
        showScrollBottom.value = detail.scrollTop > 260;
        if (!showScrollBottom.value) hasNewMessage.value = false;
    }
}

function fillPrompt(prompt: string) {
    input.value = prompt;
}

function onInputEnter(event: KeyboardEvent) {
    if (isImeEnter(event)) return;
    void handleSubmit();
}

onMounted(() => {
    void initForAgent();
});

watch(
    () => route.params.agentId,
    (next) => {
        if (typeof next !== 'string' || !next || next === agentId.value) return;
        agentId.value = next;
        void initForAgent();
    },
);

watch(
    () => chat.value?.messages.length,
    () => {
        if (showScrollBottom.value) hasNewMessage.value = true;
        else nextTick(() => scrollToBottom());
    },
);
</script>

<template>
    <PageShell>
        <ion-header class="ion-no-border">
            <ion-toolbar>
                <ion-buttons slot="start" class="shrink-0">
                    <ion-back-button default-href="/tabs/home" text="" :aria-label="t('common.back')" />
                </ion-buttons>
                <ion-title class="min-w-0 text-sm font-black">
                    <button
                        v-if="switchable"
                        type="button"
                        class="inline-flex max-w-full min-w-0 items-center gap-1 align-middle"
                        :title="t('chat.switchAgent')"
                        :aria-label="t('chat.switchAgent')"
                        @click="openAgentPicker"
                    >
                        <span class="shrink-0">{{ agentInfo?.emoji || agentInfo?.avatar || '🤖' }}</span>
                        <span class="min-w-0 truncate">{{ agentInfo?.name || t('nav.chat') }}</span>
                        <span class="app-text-faint shrink-0 text-xs">▾</span>
                    </button>
                    <template v-else>
                        <span class="mr-1">{{ agentInfo?.emoji || agentInfo?.avatar || '🤖' }}</span>
                        {{ agentInfo?.name || t('nav.chat') }}
                    </template>
                </ion-title>
                <div v-if="agentInfo" class="flex flex-wrap items-center gap-1 px-3 pb-1">
                    <ion-chip class="text-xxs">🧩 {{ agentInfo.skills?.length ?? 0 }}</ion-chip>
                    <ion-chip class="text-xxs">🛠️ {{ agentInfo.tools?.length ?? 0 }}</ion-chip>
                    <ion-chip v-if="agentInfo.knowledgeBases?.length" class="text-xxs">📚 {{ agentInfo.knowledgeBases.length }}</ion-chip>
                    <ion-chip v-if="agentInfo.mcpServers?.length" class="text-xxs">🔌 {{ agentInfo.mcpServers.length }}</ion-chip>
                </div>
                <ion-buttons slot="end" class="shrink-0">
                    <ion-button
                        color="medium"
                        fill="clear"
                        type="button"
                        class="px-2"
                        :title="t('chat.toggleTheme')"
                        :aria-label="t('chat.toggleTheme')"
                        @click="toggleMode"
                    >
                        🌓
                    </ion-button>
                    <ion-button
                        color="medium"
                        fill="clear"
                        type="button"
                        class="px-2"
                        :title="t('chat.exportMarkdown')"
                        :aria-label="t('chat.exportMarkdown')"
                        @click="copyConversationMarkdown"
                    >
                        📋
                    </ion-button>
                    <ion-button
                        color="primary"
                        fill="clear"
                        type="button"
                        class="mr-1 px-2.5 [--background:var(--app-primary-color-soft)] [--color:var(--app-primary-color-text)]"
                        :aria-label="t('nav.conversations')"
                        @click="convModalOpen = true"
                    >
                        <span>{{ conversations.length }}</span>
                    </ion-button>
                </ion-buttons>
            </ion-toolbar>
        </ion-header>

        <ion-content ref="contentRef" :scroll-events="true" @ionScroll="onScroll">
            <div class="flex h-full flex-col">
                <BulletinBanner position="chat" />
                <div class="flex-1 space-y-3.5 p-3.5">
                    <div
                        v-if="loadError"
                        class="app-bg-danger-soft app-border-danger-soft app-text-danger flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed"
                    >
                        {{ loadError }}
                    </div>

                    <template v-if="chat && chat.messages.length > 0">
                        <div v-for="{ m, segs, tools, isUser } in segments" :key="m.id" :class="['flex', isUser ? 'justify-end' : 'justify-start']">
                            <div :class="['group relative max-w-[88%] px-3.5 py-2.5 text-sm', isUser ? 'app-bubble-user' : 'app-bubble-assistant']">
                                <div v-if="!isUser && tools.length" class="mb-2 flex flex-wrap gap-1.5">
                                    <ion-chip v-for="name in tools" :key="name" class="text-xxs">🔧 {{ name }}</ion-chip>
                                </div>

                                <template v-for="(seg, i) in segs" :key="i">
                                    <div
                                        v-if="seg.kind === 'reasoning'"
                                        class="app-bg-info-soft app-border-info-soft app-text-info my-1 mb-2 flex gap-2 rounded-xl border px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap"
                                    >
                                        💭 {{ seg.value }}
                                    </div>
                                    <div v-else-if="seg.kind === 'file' && mediaUrl(seg)" class="my-1 flex flex-wrap gap-2">
                                        <button
                                            v-if="seg.isImage && !isMediaFailed(seg)"
                                            type="button"
                                            class="app-border-line overflow-hidden rounded-xl border"
                                            :aria-label="t('attachments.preview')"
                                            @click="previewImage = mediaUrl(seg)"
                                        >
                                            <img :src="mediaUrl(seg)" :alt="seg.value" class="max-h-44 object-cover" @error="markMediaFailed(seg)" />
                                        </button>
                                        <span
                                            v-else-if="seg.isImage"
                                            class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex max-w-[14rem] items-center gap-1 rounded-full border px-2 py-1.5 leading-normal font-semibold"
                                            :title="seg.value"
                                        >
                                            <span class="truncate">🖼️ {{ t('chat.imageLoadFailed') }}</span>
                                        </span>
                                        <a
                                            v-else
                                            :href="safeExternalUrl(mediaUrl(seg)) ?? undefined"
                                            target="_blank"
                                            rel="noopener"
                                            class="text-xxs app-bg-surface-3 app-border-line app-text-soft inline-flex max-w-[14rem] items-center gap-1 rounded-full border px-2 py-1.5 leading-normal font-semibold"
                                            :title="seg.value"
                                        >
                                            <span class="truncate">{{ seg.value }}</span>
                                            <span class="app-text-faint text-xxs">{{ t('chat.downloadFile') }}</span>
                                        </a>
                                    </div>
                                    <Suspense v-else-if="seg.kind === 'text'">
                                        <Markdown
                                            :value="seg.value"
                                            :plugins="plugins"
                                            :components="chatMarkdownComponents"
                                            :streaming="false"
                                            class="markdown-body"
                                        />
                                        <template #fallback>
                                            <span class="whitespace-pre-wrap">{{ seg.value }}</span>
                                        </template>
                                    </Suspense>
                                </template>

                                <button
                                    type="button"
                                    :class="[
                                        'text-xxs mt-1.5 inline-flex items-center gap-1 opacity-70 transition-opacity hover:opacity-100 active:opacity-100',
                                        copyFailedId === m.id ? 'app-text-danger' : '',
                                    ]"
                                    @click="copyMessage(m)"
                                >
                                    <span>
                                        {{
                                            copiedId === m.id
                                                ? '✓ ' + t('common.copied')
                                                : copyFailedId === m.id
                                                  ? '! ' + t('common.copyFailed')
                                                  : '📋 ' + t('common.copy')
                                        }}
                                    </span>
                                </button>
                            </div>
                        </div>
                    </template>

                    <!-- 冷启动引导 -->
                    <div v-else class="flex h-full flex-col items-center justify-center py-10 text-center">
                        <div class="app-border-brand-soft app-bg-brand-soft inline-flex h-16 w-16 items-center justify-center rounded-3xl border text-3xl">
                            {{ agentInfo?.emoji || agentInfo?.avatar || '🤖' }}
                        </div>
                        <h3 class="mt-3 text-base font-bold">{{ t('chat.welcomeTitle') }} · {{ agentInfo?.name || '' }}</h3>
                        <p class="app-text-faint mt-1 max-w-xs text-xs">{{ agentInfo?.description || t('chat.welcomeDesc') }}</p>

                        <div class="mt-6 flex w-full max-w-sm flex-col gap-2.5">
                            <div
                                v-for="prompt in starterPrompts"
                                :key="prompt"
                                class="app-border-line app-bg-surface flex items-center justify-between rounded-2xl border px-3.5 py-2.5 text-left text-xs shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md"
                            >
                                <button type="button" class="app-text-soft flex-1 text-left" @click="handleSubmit(prompt)">
                                    {{ prompt }}
                                </button>
                                <button
                                    type="button"
                                    class="app-text-faint app-hover-text-brand ml-2 shrink-0 p-1 text-xs"
                                    :title="t('chat.usePrompt')"
                                    :aria-label="t('chat.usePrompt')"
                                    @click="fillPrompt(prompt)"
                                >
                                    ✏️
                                </button>
                            </div>
                        </div>
                    </div>

                    <div
                        v-if="chat && (chat.status === 'submitted' || chat.status === 'streaming')"
                        class="app-text-faint flex items-center gap-2 py-2 text-xs"
                    >
                        <span class="inline-block animate-spin" aria-hidden="true">🌀</span>
                        <span>{{ t('chat.thinking') }}</span>
                    </div>

                    <div
                        v-if="chat?.error"
                        :class="[
                            'flex flex-col gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed',
                            isQuotaExceeded
                                ? 'app-bg-warning-soft app-border-warning-soft app-text-warning'
                                : 'app-bg-danger-soft app-border-danger-soft app-text-danger',
                        ]"
                    >
                        <template v-if="isQuotaExceeded">
                            <p class="text-sm font-bold">👑 {{ t('chat.quotaExceeded') }}</p>
                            <p class="mt-1 text-xs opacity-90">{{ t('billing.subtitle') }}</p>
                            <ion-button color="primary" fill="solid" class="mt-3" @click="router.push('/membership')">{{ t('chat.upgradeNow') }}</ion-button>
                        </template>
                        <template v-else>
                            <p>{{ errorText }}</p>
                            <button type="button" class="mt-2 font-bold underline" @click="handleRegenerate">{{ t('common.retry') }}</button>
                        </template>
                    </div>
                </div>

                <div v-if="showScrollBottom" class="fixed right-4 bottom-20 z-50">
                    <button
                        type="button"
                        class="app-bg-brand flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-bold shadow-lg transition-transform active:scale-95"
                        @click="scrollToBottom"
                    >
                        <span>↓ {{ t('chat.scrollToBottom') }}</span>
                        <span v-if="hasNewMessage" class="app-bg-warning flex h-2 w-2 animate-ping rounded-full" />
                    </button>
                </div>

                <!-- 输入栏 -->
                <div class="app-bg-surface app-border-line sticky bottom-0 border-t p-3">
                    <div v-if="pendingAttachments.length" class="mb-2 flex flex-wrap gap-2">
                        <ion-chip v-for="a in pendingAttachments" :key="a.id" class="max-w-[13rem] py-1">
                            <span class="truncate">{{ a.filename }}</span>
                            <span class="app-text-faint text-xxs">{{ formatBytes(a.size) }}</span>
                            <button type="button" class="app-text-faint" :aria-label="t('common.delete')" @click="removePendingAttachment(a.id)">✕</button>
                        </ion-chip>
                    </div>
                    <div
                        v-if="attachError"
                        class="app-bg-danger-soft app-border-danger-soft app-text-danger text-xxs mb-2 flex gap-2 rounded-lg border px-3 py-2 leading-relaxed"
                    >
                        {{ attachError }}
                    </div>

                    <div class="flex items-center gap-2">
                        <ion-button
                            color="medium"
                            fill="clear"
                            type="button"
                            class="h-9 w-9 shrink-0 [--padding-end:0] [--padding-start:0]"
                            :title="t('chat.attach')"
                            :aria-label="t('chat.attach')"
                            :disabled="attachUploading"
                            @click="openAttachPicker"
                        >
                            {{ attachUploading ? '⏳' : '📎' }}
                        </ion-button>
                        <div class="relative flex-1">
                            <input
                                v-model="input"
                                :placeholder="t('chat.inputPlaceholder')"
                                :aria-label="t('chat.inputPlaceholder')"
                                class="app-border-line app-bg-surface app-text-strong w-full rounded-md border px-3 py-2 pr-7 text-sm transition-colors outline-none placeholder:text-[var(--app-text-color-placeholder)] focus:border-[var(--app-primary-color)]"
                                enterkeyhint="send"
                                @keyup.enter="onInputEnter"
                            />
                            <button
                                v-if="input"
                                type="button"
                                class="app-text-faint app-hover-text-strong absolute top-1/2 right-2 -translate-y-1/2 text-xs"
                                :title="t('chat.clearInput')"
                                :aria-label="t('chat.clearInput')"
                                @click="input = ''"
                            >
                                ✕
                            </button>
                        </div>
                        <ion-button
                            color="medium"
                            fill="outline"
                            v-if="chat?.status === 'streaming' || chat?.status === 'submitted'"
                            type="button"
                            @click="chat?.stop()"
                        >
                            {{ t('chat.stop') }}
                        </ion-button>
                        <ion-button color="primary" fill="solid" v-else type="button" class="px-5" :disabled="sending" @click="handleSubmit()">
                            {{ t('chat.send') }}
                        </ion-button>
                    </div>
                </div>
            </div>
        </ion-content>

        <ChatAttachmentModal
            :is-open="attachPickerOpen"
            :native-shell="nativeShell"
            :uploading="attachUploading"
            :loading="attachLoading"
            :options="attachOptions"
            :pending-ids="pendingAttachmentIds"
            @close="attachPickerOpen = false"
            @attach-from-device="attachFromDevice"
            @pick="pickAttachment"
        />

        <!-- 附件图片预览：交给 ion-modal 统一处理 Esc / 遮罩关闭、焦点圈闭与滚动锁 -->
        <ion-modal :is-open="!!previewImage" class="preview-modal" @did-dismiss="previewImage = ''">
            <ion-content :scroll-y="false" class="preview-modal-content">
                <div class="relative flex h-full w-full items-center justify-center p-4" @click="previewImage = ''">
                    <button
                        type="button"
                        class="app-bg-surface-3 app-text-strong absolute top-4 right-4 z-10 flex h-11 w-11 items-center justify-center rounded-full text-lg"
                        :aria-label="t('common.close')"
                        @click.stop="previewImage = ''"
                    >
                        ✕
                    </button>
                    <img :src="previewImage" :alt="t('attachments.preview')" class="max-h-full max-w-full rounded-xl object-contain" @click.stop />
                </div>
            </ion-content>
        </ion-modal>

        <ChatHistoryModal
            :is-open="convModalOpen"
            :conversations="conversations"
            @close="convModalOpen = false"
            @new-chat="resetToDraft()"
            @select="switchConversation"
            @rename="renameConv"
            @delete="deleteConv"
        />

        <ChatAgentPickerModal
            :is-open="agentModalOpen"
            :agent-id="agentId"
            :agents="agents"
            :loading="agentsLoading"
            :error="agentsError"
            @close="agentModalOpen = false"
            @select="selectAgent"
            @retry="() => agentsQuery.refetch()"
        />
    </PageShell>
</template>
