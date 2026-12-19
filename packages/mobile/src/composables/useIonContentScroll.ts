import { ref } from 'vue';

/** IonContent 组件实例：Ionic Vue 把宿主元素暴露在 $el 上，滚动方法挂在宿主元素的原型上 */
export interface IonContentHandle {
    $el?: { scrollToTop?: (duration?: number) => void };
    scrollToTop?: (duration?: number) => void;
}

/**
 * IonContent 的程序化滚动（回到顶部）。
 *
 * 筛选、翻页、搜索之后内容区如果停在上一次的滚动位置，新列表看起来像「没变化」；
 * Ionic 的滚动方法在宿主元素上，组件 ref 拿到的是 Vue 包装实例，要经 $el 取宿主再调用。
 * 附件 / 资讯 / 消息 / 订单四个列表页共用，用法：`<ion-content ref="contentRef">` + 触发加载前调 scrollToTop()。
 */
export function useIonContentScroll() {
    const contentRef = ref<IonContentHandle | null>(null);

    /** 回到内容区顶部（带 300ms 过渡）；内容不足一屏时 Ionic 内部不会产生位移 */
    function scrollToTop(): void {
        const handle = contentRef.value;
        const host = handle?.$el ?? handle;
        const scrollToTopFn = host?.scrollToTop;
        if (typeof scrollToTopFn !== 'function') return;
        scrollToTopFn.call(host, 300);
    }

    return { contentRef, scrollToTop };
}
