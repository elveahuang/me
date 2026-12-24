import App from '@/App.vue';
import { initTheme } from '@/composables/useTheme';
import { i18n, initMobileLocale } from '@/i18n';
import { queryClient } from '@/lib/query-client';
import router from '@/router';
import '@/theme/main.css';
import { initFavoritesStore } from '@commons/preferences';
import { IonicVue } from '@ionic/vue';
import { VueQueryPlugin } from '@tanstack/vue-query';
import { createApp } from 'vue';

// 首屏渲染前先把主题写到 <html>，避免闪色
initTheme();
// 同样在挂载前把 <html lang> 对齐到持久化的语言偏好
initMobileLocale();
initFavoritesStore();

const app = createApp(App).use(IonicVue).use(router).use(i18n).use(VueQueryPlugin, { queryClient });

router.isReady().then(() => {
    app.mount('#app');
});
