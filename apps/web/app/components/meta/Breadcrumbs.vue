<script setup lang="ts">
import { breadcrumbJsonLd } from "~/utils/seo";

/**
 * Visible breadcrumb trail + its BreadcrumbList JSON-LD, from the language's
 * root (the landing in French, /en/meta in English). The last item is the
 * current page (plain text).
 */
const props = defineProps<{ items: { name: string; path: string }[] }>();
const { t, crumbs } = usePublicI18n();
const trail = computed(() => crumbs(props.items));
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(() => breadcrumbJsonLd(siteUrl, trail.value));
</script>

<template>
  <nav :aria-label="t.crumbs.aria" class="text-xs text-muted">
    <template v-for="(item, index) in trail" :key="item.path">
      <NuxtLink v-if="index < trail.length - 1" :to="item.path" class="hover:text-foreground">{{ item.name }}</NuxtLink>
      <span v-else aria-current="page">{{ item.name }}</span>
      <span v-if="index < trail.length - 1"> / </span>
    </template>
  </nav>
</template>
