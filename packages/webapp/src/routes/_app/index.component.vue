<script setup lang="ts">
import { useSession } from '~/lib/app-state';
import { Route } from './index';

const { session } = useSession();
const homeData = Route.useLoaderData();
</script>

<template>
    <HomeChat v-if="session" :initial-data="homeData" />
    <WelcomeLanding v-else />
</template>
