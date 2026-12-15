import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { isAppLocale, writeLocaleCookie, writeStoredLocale, type AppLocale } from '~/lib/i18n';

export function useAppLocale() {
    const { locale } = useI18n();
    const currentLocale = computed<AppLocale>(() => (isAppLocale(locale.value) ? locale.value : 'zh-CN'));

    function setLocale(next: AppLocale) {
        if (!isAppLocale(next)) return;
        locale.value = next;
        if (typeof document !== 'undefined') {
            writeLocaleCookie(next);
            writeStoredLocale(next);
        }
    }

    return { locale: currentLocale, setLocale, rawLocale: locale };
}

export function useLocale() {
    return useAppLocale();
}
