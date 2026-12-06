<script setup lang="ts">
import type { PublicMapListResponse } from "@hots-stats/shared-types";

definePageMeta({ layout: "public" });

const { t, paths } = usePublicI18n();
const mode = usePublicMode();
const { data, error } = await usePublicApi<PublicMapListResponse>("/public/meta/maps", {
  query: () => ({ mode: mode.value }),
});
if (error.value && !data.value) {
  throw createError({ statusCode: 503, statusMessage: t.value.errors.unavailable, fatal: true });
}

useSiteSeo({
  title: () => t.value.maps.title,
  description: () => t.value.maps.description,
  path: () => paths.value.maps,
  image: "/og/meta-cartes-index.png",
});
</script>

<template>
  <div v-if="data" class="space-y-6">
    <header class="space-y-3">
      <MetaBreadcrumbs
        :items="[
          { name: t.crumbs.meta, path: paths.meta },
          { name: t.crumbs.maps, path: paths.maps },
        ]"
      />
      <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ t.maps.h1 }}</h1>
      <p class="max-w-3xl text-muted">{{ t.maps.intro }}</p>
      <MetaModeTabs />
    </header>

    <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <li v-for="map in data.maps" :key="map.mapId">
        <NuxtLink :to="paths.map(map.mapId)" class="group block overflow-hidden rounded-lg border border-border bg-surface transition-colors hover:border-brand">
          <MapsMapImage :map-id="map.mapId" :name="map.mapName" rounded="" />
          <div class="p-4">
            <h2 class="font-heading font-medium group-hover:text-brand">{{ map.mapName }}</h2>
            <p class="mt-1 text-sm text-muted">
              <template v-if="map.totalMatches > 0">{{ t.maps.line(map.totalMatches, formatDuration(map.avgDurationSeconds)) }}</template>
              <template v-else>{{ t.maps.none }}</template>
            </p>
          </div>
        </NuxtLink>
      </li>
    </ul>

    <MetaSignupCta :title="t.maps.ctaTitle" :text="t.maps.ctaText" />
  </div>
</template>
