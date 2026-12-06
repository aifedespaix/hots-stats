<script setup lang="ts">
import { PUBLIC_META_MODE_KEYS } from "@hots-stats/shared-types";

// Plain links (not buttons): each filtered view is a real, shareable URL.
// They all declare the unfiltered page as canonical (useSiteSeo), so search
// engines index one page, not four near-duplicates.
const route = useRoute();
const mode = usePublicMode();
const i18n = usePublicI18n();

function linkFor(key: string) {
  const query = { ...route.query };
  if (key === "all") delete query.mode;
  else query.mode = key;
  return { path: route.path, query };
}
</script>

<template>
  <nav :aria-label="i18n.t.value.modes.aria" class="inline-flex flex-wrap items-center gap-1 rounded-full border border-border bg-surface p-1 text-sm">
    <NuxtLink
      v-for="key in PUBLIC_META_MODE_KEYS"
      :key="key"
      :to="linkFor(key)"
      rel="nofollow"
      :aria-current="mode === key ? 'page' : undefined"
      class="rounded-full px-3 py-1 transition-colors"
      :class="mode === key ? 'bg-brand/25 font-medium text-foreground ring-1 ring-brand' : 'text-muted hover:text-foreground'"
    >
      {{ i18n.mode(key) }}
    </NuxtLink>
  </nav>
</template>
