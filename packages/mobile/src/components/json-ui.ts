import type { JsonUiComponentName } from '@commons/contract';
import type { Component } from 'vue';
import JrAlert from './JrAlert.vue';
import JrBadge from './JrBadge.vue';
import JrCard from './JrCard.vue';
import JrStat from './JrStat.vue';

/**
 * json-render 组件目录（webapp 的 server/utils/catalog.ts）在移动端的 Vue 实现。
 * 受 @commons/contract 的 JsonUiComponentName 静态约束，与 webapp 保持同名映射。
 */
export const uiComponents = {
    Card: JrCard,
    Stat: JrStat,
    Badge: JrBadge,
    Alert: JrAlert,
} satisfies Record<JsonUiComponentName, Component>;
