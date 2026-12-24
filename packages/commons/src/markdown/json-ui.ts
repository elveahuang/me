import jsonRender from '@comark/plugin-json-render';
import { JSONUIProvider, Renderer } from '@json-render/vue';
import { defineComponent, h, type Component, type PropType } from 'vue';
import { badgeTone, type JsonUiComponentName } from '../contract';

/**
 * json-render 组件目录（server/utils/catalog.ts）对应的 Vue 实现（Web / Mobile 共用）。
 * 组件名受 @commons/contract 的 JsonUiComponentName 静态约束，必须与 catalog 一一对应。
 * 用纯 render 函数实现，避免在共享包中引入 SFC 编译链；样式只使用共享 app-* 语义类。
 */

const JrCard = defineComponent({
    name: 'JrCard',
    props: {
        title: { type: String as PropType<string | null>, default: null },
        description: { type: String as PropType<string | null>, default: null },
    },
    setup(props, { slots }) {
        return () =>
            h('div', { class: 'app-border-line app-bg-surface my-2.5 rounded-2xl border p-3.5 shadow-sm' }, [
                props.title ? h('div', { class: 'text-sm font-semibold' }, props.title) : null,
                props.description ? h('div', { class: 'app-text-muted mt-0.5 text-xs' }, props.description) : null,
                h('div', { class: 'mt-2' }, slots.default?.()),
            ]);
    },
});

const JrStat = defineComponent({
    name: 'JrStat',
    props: {
        label: { type: String as PropType<string | null>, default: null },
        value: { type: String as PropType<string | null>, default: null },
        hint: { type: String as PropType<string | null>, default: null },
    },
    setup(props) {
        return () =>
            h('div', { class: 'app-border-line app-bg-surface my-2.5 inline-flex min-w-32 flex-col rounded-2xl border px-3.5 py-2.5 shadow-sm' }, [
                h('span', { class: 'app-text-muted text-xs font-medium' }, props.label ?? ''),
                h('span', { class: 'app-text-brand mt-1 text-xl font-bold tabular-nums' }, props.value ?? ''),
                props.hint ? h('span', { class: 'app-text-faint mt-0.5 text-xs' }, props.hint) : null,
            ]);
    },
});

const JrBadge = defineComponent({
    name: 'JrBadge',
    props: {
        label: { type: String as PropType<string | null>, default: null },
        tone: { type: String as PropType<string | null>, default: 'neutral' },
    },
    setup(props) {
        return () =>
            h(
                'span',
                {
                    class: ['text-xxs my-0.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 leading-normal font-bold', badgeTone(props.tone)],
                },
                props.label ?? '',
            );
    },
});

const JrAlert = defineComponent({
    name: 'JrAlert',
    props: {
        message: { type: String as PropType<string | null>, default: null },
        level: { type: String as PropType<string | null>, default: 'info' },
    },
    setup(props) {
        const levelClasses: Record<string, string> = {
            info: 'app-bg-info-soft app-border-info-soft app-text-info',
            success: 'app-bg-success-soft app-border-success-soft app-text-success',
            warning: 'app-bg-warning-soft app-border-warning-soft app-text-warning',
            danger: 'app-bg-danger-soft app-border-danger-soft app-text-danger',
        };
        return () =>
            h(
                'div',
                {
                    role: 'alert',
                    class: ['my-2.5 flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed', levelClasses[props.level ?? 'info'] ?? levelClasses.info],
                },
                props.message ?? '',
            );
    },
});

export const uiComponents = {
    Card: JrCard,
    Stat: JrStat,
    Badge: JrBadge,
    Alert: JrAlert,
} satisfies Record<JsonUiComponentName, Component>;

/**
 * `@comark/plugin-json-render@0.11` 把 ```spec / ```json-render 代码块解析成
 * `{ root, elements }` 规格并交给名为 `JsonRender` 的组件（props: `spec`、`loading`）。
 * 服务端 catalog.prompt() 当前要求模型输出 ```spec 围栏，这里同时兼容旧 ```json-render 围栏。
 */
export function createJsonRenderPlugin() {
    return jsonRender({ languages: ['spec', 'json-render'] });
}

/**
 * 把 uiComponents 包装成 @json-render/vue Renderer 需要的 registry：
 * ElementRenderer 以 { element, emit, on, bindings, loading } 和默认/命名插槽渲染每个组件，
 * 这里取 element.props 还原为原 Jr* 组件的 props。
 */
function toRegistryComponent(name: keyof typeof uiComponents) {
    const component = uiComponents[name];
    return defineComponent({
        name: `JsonRenderRegistry_${name}`,
        props: {
            element: { type: Object, required: true },
            emit: { type: Function, required: true },
            on: { type: Function, required: true },
            bindings: { type: Object, default: undefined },
            loading: { type: Boolean, default: false },
        },
        setup(registryProps, { slots }) {
            return () =>
                h(
                    component,
                    {
                        ...((registryProps.element as { props?: Record<string, unknown> }).props ?? {}),
                    },
                    slots,
                );
        },
    });
}

export const jsonRenderRegistry: Record<string, Component> = Object.fromEntries(
    (Object.keys(uiComponents) as Array<keyof typeof uiComponents>).map((name) => [name, toRegistryComponent(name)]),
);

export interface JsonRenderSpec {
    root?: string;
    elements?: Record<string, unknown>;
    state?: Record<string, unknown>;
}

/** 渲染由 @comark/plugin-json-render 解析出的 json-render 节点 */
export const JsonRender = defineComponent({
    name: 'JsonRender',
    props: {
        spec: { type: Object as PropType<JsonRenderSpec | null>, default: null },
        loading: { type: Boolean, default: false },
    },
    setup(props) {
        return () => {
            const spec = props.spec;
            if (!spec || typeof spec.root !== 'string' || !spec.elements) return null;
            return h(
                JSONUIProvider,
                {
                    registry: jsonRenderRegistry,
                    initialState: spec.state ?? {},
                },
                {
                    default: () =>
                        h(Renderer, {
                            spec: spec as never,
                            registry: jsonRenderRegistry,
                            loading: props.loading,
                        }),
                },
            );
        };
    },
});

/** 给 `<Markdown :components="...">` 用的组件映射：Comark 把 `json-render` 标签解析为 `JsonRender` */
export const jsonRenderComponents = { JsonRender };

/** 聊天类 Markdown 渲染需要同时挂载生成式 UI 目录组件与 spec 渲染入口 */
export const chatMarkdownComponents = {
    ...uiComponents,
    ...jsonRenderComponents,
};
