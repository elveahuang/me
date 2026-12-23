<script setup lang="ts">
import { formatDate, isBulletinActive, type BulletinListResponse, type BulletinRecord } from '@commons/contract';
import { queryKeys } from '@commons/query';
import { useQuery } from '@tanstack/vue-query';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { useRouter } from 'vue-router';
import { api } from '../api/auth';
import { renderableMediaUrl } from '../utils/media-url';
import { openLinkSafely, safeLinkHref } from '../utils/nav-link';

/**
 * 宣传栏（移动端）。位置语义与服务端一致：global 全站可见，home/chat 各自命中。
 * 关闭状态存 localStorage，避免同一设备反复弹出已读内容。
 */
const props = withDefaults(defineProps<{ position: 'home' | 'chat' | 'global' }>(), { position: 'home' });

const { t } = useI18n();

const bulletinQuery = useQuery({
    queryKey: queryKeys.bulletins.byPosition(props.position),
    queryFn: async ({ signal }) => {
        const res = await api<BulletinListResponse>(`/api/bulletins?position=${encodeURIComponent(props.position)}`, { signal });
        return (res.bulletins ?? []).filter((item) => isBulletinActive(item));
    },
    staleTime: 60_000,
});
const bulletins = computed<BulletinRecord[]>(() => bulletinQuery.data.value ?? []);
const dismissed = ref<string[]>([]);

/** 与 Web 端 BulletinBanner 同一套 flex gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed 级别类：色块由主题令牌给出，深色模式才不会读不出来 */
const levelClass: Record<string, string> = {
    info: 'app-bg-info-soft app-border-info-soft app-text-info',
    success: 'app-bg-success-soft app-border-success-soft app-text-success',
    warning: 'app-bg-warning-soft app-border-warning-soft app-text-warning',
    danger: 'app-bg-danger-soft app-border-danger-soft app-text-danger',
};

onMounted(() => {
    try {
        // localStorage 里可能是任何 JSON（旧版本/手工改动），只有字符串数组才可用
        const raw = JSON.parse(localStorage.getItem('mobile_dismissed_bulletins') || '[]');
        dismissed.value = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : [];
    } catch {
        dismissed.value = [];
    }
});

const visible = computed(() => bulletins.value.filter((item) => !dismissed.value.includes(item.id)));

const router = useRouter();

/**
 * 宣传栏链接：站内相对地址走应用内路由，http(s) 外链交给系统浏览器，其它协议（javascript: / data: 等）忽略。
 * 协议白名单与跳转动作收口在 openLinkSafely——原生壳里 target=_blank 的新窗口会解析到
 * capacitor://localhost（404）或跳出 App 到系统浏览器，视图不各自判断。
 */
function openLink(url: string) {
    openLinkSafely(router, url);
}

function dismiss(id: string) {
    dismissed.value.push(id);
    try {
        localStorage.setItem('mobile_dismissed_bulletins', JSON.stringify(dismissed.value.slice(-50)));
    } catch {
        // 存储不可用时忽略
    }
}
</script>

<template>
    <div v-if="visible.length" class="space-y-2 px-4 pt-3">
        <div
            v-for="item in visible"
            :key="item.id"
            :class="['flex items-start gap-2 rounded-lg border px-3 py-2 text-sm leading-relaxed', levelClass[item.level] ?? levelClass.info]"
        >
            <!-- 相对地址在原生壳会解析到 capacitor://localhost 而 404：renderableMediaUrl 在原生壳下
                 对非 http(s) 地址返回空串（整块隐藏），浏览器同源照常渲染 -->
            <img
                v-if="renderableMediaUrl(item.imageUrl)"
                :src="renderableMediaUrl(item.imageUrl)"
                :alt="item.title"
                class="h-10 w-10 shrink-0 rounded-lg object-cover"
            />
            <div class="min-w-0 flex-1">
                <p class="text-xs font-bold">{{ item.title }}</p>
                <p v-if="item.content" class="app-text-muted text-xxs mt-0.5 line-clamp-2 leading-relaxed">{{ item.content }}</p>
                <div class="mt-1.5 flex items-center gap-2">
                    <!-- href 只用于语义与长按菜单：站内路径给映射后的路由、外链给通过白名单的地址、
                         其它协议不渲染 href；真正的跳转由 openLink 统一处理 -->
                    <a
                        v-if="item.linkUrl"
                        :href="safeLinkHref(item.linkUrl)"
                        class="app-text-brand text-xxs cursor-pointer font-semibold underline hover:underline"
                        @click.prevent="openLink(item.linkUrl)"
                    >
                        {{ item.linkText || t('common.viewDetail') }}
                    </a>
                    <span v-if="item.endsAt" class="app-text-faint text-xxs">{{ t('common.endsAt', { date: formatDate(item.endsAt) }) }}</span>
                </div>
            </div>
            <button type="button" class="app-text-faint -m-1 shrink-0 p-1.5 text-xs leading-none" :aria-label="t('common.close')" @click="dismiss(item.id)">
                ✕
            </button>
        </div>
    </div>
</template>
