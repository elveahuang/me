<script setup lang="ts">
import { useI18n } from 'vue-i18n';
import { getRouteApi } from '@tanstack/vue-router';
import { useSession, useSiteSettings } from '~/lib/app-state';
import { useSeoMeta } from '~/lib/head';

const { t } = useI18n();
const { session } = useSession();
const siteTitle = useSiteSettings().siteTitle;
const homeData = getRouteApi('/_app/').useLoaderData();
const seoDescription = computed(() => t('home.seoDescription'));
useSeoMeta({
    description: seoDescription,
    ogTitle: siteTitle,
    ogDescription: seoDescription,
});
</script>

<template>
    <HomeChat v-if="session" :initial-data="homeData" />
    <WelcomeLanding v-else />
</template>
