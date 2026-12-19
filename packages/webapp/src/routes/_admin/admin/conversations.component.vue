<script setup lang="ts">
import { extractApiError, formatDate } from '@commons/contract';
import { useI18n } from 'vue-i18n';
const { confirmDialog } = useConfirm();

const { t } = useI18n();

interface ConversationRow {
    id: string;
    title: string;
    userId: string;
    userName: string;
    userEmail: string;
    agentName: string;
    updatedAt: string;
}
interface MessageRow {
    id: string;
    role: string;
    parts: { type: string; content?: string; source?: { value?: string }; metadata?: { filename?: string }; name?: string; output?: unknown }[];
}
type ConversationDetail = { conversation: ConversationRow; messages: MessageRow[] };

const conversations = ref<ConversationRow[]>([]);
/** 库内可展示会话总数与本页截断上限：列表只带最近 limit 条，chip 不能再拿本页长度当「共 N」 */
const serverTotal = ref(0);
const serverLimit = ref(200);
const detail = ref<ConversationDetail | null>(null);
/** 详情面板的单飞序号：只有最后一次点击的响应可以写入 detail */
let detailToken = 0;
const searchKeyword = ref('');
const loading = ref(true); // 首帧即加载态：数据要等挂载后的请求，初值 false 会让「暂无…」空态先闪一帧，SSR 首屏更是直接把空态发给用户
const error = ref('');

const filteredConversations = computed(() => {
    const q = searchKeyword.value.trim().toLowerCase();
    if (!q) return conversations.value;
    return conversations.value.filter(
        (c) =>
            c.title.toLowerCase().includes(q) ||
            c.agentName.toLowerCase().includes(q) ||
            c.userName.toLowerCase().includes(q) ||
            c.userEmail.toLowerCase().includes(q),
    );
});

async function load() {
    loading.value = true;
    error.value = '';
    try {
        const res = await $fetch<{ conversations: ConversationRow[]; total: number; limit: number }>('/api/admin/conversations');
        conversations.value = res.conversations;
        serverTotal.value = res.total;
        serverLimit.value = res.limit;
    } catch (e) {
        // 失败时清空列表并给出提示，避免把「加载失败」显示成「没有会话」
        conversations.value = [];
        serverTotal.value = 0;
        error.value = extractApiError(e, t('common.loadFailed'));
    } finally {
        loading.value = false;
    }
}

onMounted(load);

async function open(row: ConversationRow) {
    error.value = '';
    const token = ++detailToken;
    // 先收起上一份详情：慢响应或失败时，右侧面板不会把「上一个会话的内容」当作刚点开的这个来读
    detail.value = null;
    try {
        const res = await $fetch<ConversationDetail>(`/api/admin/conversations/${encodeURIComponent(row.id)}`);
        if (token !== detailToken) return;
        detail.value = res;
    } catch (e) {
        if (token !== detailToken) return;
        error.value = extractApiError(e, t('common.loadFailed'));
    }
}

/** 关闭详情：同时作废在途请求，否则「点开→立刻关掉」会让响应回来时面板自己复活 */
function closeDetail() {
    detailToken += 1;
    detail.value = null;
}

async function remove(id: string) {
    if (!(await confirmDialog(t('chat.deleteConfirm')))) return;
    error.value = '';
    try {
        await $fetch(`/api/admin/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' });
        closeDetail();
        await load();
    } catch (e) {
        error.value = extractApiError(e, t('common.error'));
    }
}

function textOf(parts: MessageRow['parts']) {
    return (parts ?? [])
        .map((p) => {
            if (p.type === 'text') return typeof p.content === 'string' ? p.content : '';
            if (p.type === 'image' || p.type === 'document') return `[${p.metadata?.filename || '附件'}]`;
            return '';
        })
        .join('');
}
</script>

<template>
    <div class="space-y-6">
        <div class="mb-0 flex flex-wrap items-end justify-between gap-3">
            <div>
                <h1 class="app-text-strong text-xl font-extrabold tracking-tight">{{ t('nav.conversations') }}</h1>
                <p class="app-text-faint mt-0.5 text-xs leading-normal">{{ t('adminForm.convSubtitle') }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
                <UBadge color="neutral" variant="soft" size="xs" class="rounded-full">{{
                    searchKeyword.trim()
                        ? t('adminForm.convFilteredChip', { n: filteredConversations.length })
                        : t('adminForm.convTotalChip', { n: serverTotal })
                }}</UBadge>
                <UBadge color="neutral" variant="soft" size="xs" v-if="!searchKeyword.trim() && serverTotal > conversations.length" class="rounded-full">{{
                    t('adminForm.convTruncatedChip', { limit: serverLimit })
                }}</UBadge>
                <UButton color="neutral" variant="outline" size="sm" type="button" @click="load">🔄 {{ t('common.refresh') }}</UButton>
            </div>
        </div>

        <!-- 检索工具条 -->
        <UCard :ui="{ body: 'p-0' }" class="p-3">
            <div class="relative w-full">
                <UInput
                    size="sm"
                    v-model="searchKeyword"
                    :placeholder="t('admin.searchConversations')"
                    :aria-label="t('admin.searchConversations')"
                    class="w-full"
                    :ui="{ base: 'pr-8 text-xs' }"
                />
                <button
                    v-if="searchKeyword"
                    type="button"
                    class="app-text-faint absolute top-1/2 right-3 -translate-y-1/2 text-xs hover:opacity-70"
                    :aria-label="t('common.clear')"
                    @click="searchKeyword = ''"
                >
                    ✕
                </button>
            </div>
        </UCard>

        <UAlert color="error" variant="soft" v-if="error"
            ><template #description
                >{{ error }} <button type="button" class="ml-2 underline hover:no-underline" @click="load">{{ t('common.retry') }}</button></template
            ></UAlert
        >

        <div class="flex flex-col gap-6 lg:flex-row">
            <!-- 会话列表 -->
            <div class="w-full lg:w-1/2">
                <div class="app-border-line app-bg-surface w-full overflow-x-auto rounded-xl border">
                    <table
                        class="[&_thead]:app-bg-surface-2 [&_thead]:text-xxs [&_thead]:app-text-muted [&_tbody_tr+tr]:app-border-line [&_tbody_tr:hover]:app-bg-surface-2 w-full border-collapse text-xs [&_tbody_tr+tr]:border-t [&_td]:px-3 [&_td]:py-2.5 [&_td]:align-middle [&_td]:whitespace-nowrap [&_th]:px-3 [&_th]:py-2.5 [&_th]:text-left [&_th]:whitespace-nowrap [&_thead]:font-bold"
                    >
                        <thead>
                            <tr>
                                <th>{{ t('nav.chat') }}</th>
                                <th>{{ t('nav.users') }}</th>
                                <th class="text-right">{{ t('common.actions') }}</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr v-for="c in filteredConversations" :key="c.id" :class="detail?.conversation?.id === c.id ? 'app-bg-brand-soft' : ''">
                                <td>
                                    <p class="app-text-strong max-w-[200px] truncate font-bold">{{ c.title }}</p>
                                    <p class="app-text-faint mt-0.5 text-xs">{{ c.agentName }} · {{ formatDate(c.updatedAt) }}</p>
                                </td>
                                <td>
                                    <p class="app-text-soft font-semibold">{{ c.userName }}</p>
                                    <p class="app-text-faint app-text-xxs max-w-[150px] truncate">{{ c.userEmail }}</p>
                                </td>
                                <td>
                                    <div class="flex items-center justify-end gap-1">
                                        <UButton color="primary" variant="soft" size="sm" @click="open(c)">{{ t('adminForm.view') }}</UButton>
                                        <UButton color="error" variant="soft" size="sm" @click="remove(c.id)">{{ t('common.delete') }}</UButton>
                                    </div>
                                </td>
                            </tr>
                            <tr v-if="!filteredConversations.length && !loading">
                                <td colspan="3" class="whitespace-normal">
                                    <div class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                                        <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">💬</span>
                                        <p class="app-text-strong text-sm font-bold">{{ t('admin.noData') }}</p>
                                        <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('adminForm.convEmptyFiltered') }}</p>
                                    </div>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                    <div v-if="loading" class="space-y-2 p-4">
                        <USkeleton v-for="i in 4" :key="i" class="h-10 rounded-xl" />
                    </div>
                </div>
            </div>

            <!-- 会话详情面板 -->
            <div class="w-full lg:w-1/2">
                <!-- sticky 只在 lg 双栏时有意义；窄屏单列下吸顶会盖住列表内容 -->
                <UCard :ui="{ body: 'p-0' }" v-if="detail" class="space-y-4 p-6 lg:sticky lg:top-20">
                    <div class="app-border-line flex items-center justify-between border-b pb-3">
                        <div class="min-w-0">
                            <h2 class="app-text-strong max-w-full truncate text-base font-black">{{ detail.conversation.title }}</h2>
                            <p class="app-text-faint mt-0.5 truncate text-xs">{{ detail.conversation.agentName }} · {{ detail.conversation.userEmail }}</p>
                        </div>
                        <button class="app-text-faint shrink-0 p-1.5 hover:opacity-70" :aria-label="t('common.close')" @click="closeDetail">✕</button>
                    </div>

                    <div class="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
                        <div
                            v-for="m in detail.messages"
                            :key="m.id"
                            :class="[
                                'rounded-2xl border p-3.5 text-xs',
                                m.role === 'user' ? 'app-border-brand-soft app-bg-brand-soft ml-8' : 'app-border-line app-bg-surface-2 mr-8',
                            ]"
                        >
                            <p class="app-text-xxs mb-1 font-bold tracking-wider uppercase" :class="m.role === 'user' ? 'app-text-brand' : 'app-text-muted'">
                                {{ m.role === 'user' ? '👤 User' : '🤖 Assistant' }}
                            </p>
                            <p class="app-text-strong leading-relaxed whitespace-pre-wrap">{{ textOf(m.parts) || t('adminForm.convNoPlainText') }}</p>
                        </div>
                    </div>
                </UCard>
                <UCard :ui="{ body: 'p-0' }" v-else class="flex flex-col items-center justify-center gap-1 px-5 py-8 text-center">
                    <span class="app-bg-surface-2 app-text-faint flex h-12 w-12 items-center justify-center rounded-xl text-2xl">🔍</span>
                    <p class="app-text-faint max-w-xs text-xs leading-normal">{{ t('adminForm.convDetailHint') }}</p>
                </UCard>
            </div>
        </div>
    </div>
</template>
