<script setup lang="ts">
import { Link } from '@tanstack/vue-router';
</script>

<template>
    <div class="app-card mx-auto mt-16 max-w-md p-8 text-center">
        <p class="text-5xl font-black">404</p>
        <p class="app-text-faint mt-3 text-sm">页面不存在</p>
        <Link to="/" class="app-btn app-btn-primary mt-6 inline-flex">返回首页</Link>
    </div>
</template>
