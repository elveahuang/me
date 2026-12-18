<script setup lang="ts">
import type { ConversationSummary } from '@commons/contract';
import { useI18n } from 'vue-i18n';

/**
 * 移动端会话历史抽屉（< md 才渲染）：HomeChat 与 /chat/[agentId] 共用。
 *
 * 会话侧栏（ConversationList）窄屏下隐藏，本组件承载它的抽屉形态：
 * 抽屉交互（遮罩点击 / Esc 关闭、焦点圈闭、滚动锁与焦点归还）由 USlideover 承载；
 * 「视口跨过 md 变宽时自动关闭」由父级持有 open 状态并挂 useCloseDrawerOnWide。
 * 选中/新建会话后组件自行关闭——父级只需要处理业务侧的状态切换。
 */
withDefaults(
    defineProps<{
        /** 开关由父级持有：父级需要在 open 上挂 useCloseDrawerOnWide 与路由 watch */
        open: boolean;
        conversations: ConversationSummary[];
        activeId?: string | null;
        loading?: boolean;
        error?: string;
        /** 首页列表跨智能体，需要显示每条会话所属的智能体 */
        showAgentName?: boolean;
    }>(),
    { activeId: null, loading: false, error: '', showAgentName: false },
);

const emit = defineEmits<{
    close: [];
    select: [payload: { id: string; agentId: string }];
    create: [];
    /** 重命名/删除成功：父级刷新会话清单 */
    changed: [];
    deleted: [id: string];
}>();

const { t } = useI18n();

function onSelect(payload: { id: string; agentId: string }) {
    emit('select', payload);
    emit('close');
}

function onCreate() {
    emit('create');
    emit('close');
}
</script>

<template>
    <USlideover
        :open="open"
        :title="t('chat.recentConversations')"
        side="left"
        :ui="{ content: 'max-w-xs sm:max-w-xs md:hidden' }"
        @update:open="(value: boolean) => !value && emit('close')"
    >
        <template #body>
            <ConversationList
                variant="drawer"
                :conversations="conversations"
                :active-id="activeId"
                :loading="loading"
                :error="error"
                :show-agent-name="showAgentName"
                @select="onSelect"
                @create="onCreate"
                @changed="emit('changed')"
                @deleted="(id: string) => emit('deleted', id)"
            />
        </template>
    </USlideover>
</template>
