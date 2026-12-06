<script setup lang="ts">
import type { PublicMapListResponse } from "@hots-stats/shared-types";
import { breadcrumbJsonLd, publicPaths } from "~/utils/seo";

definePageMeta({ layout: "public" });

const mode = usePublicMode();
const { data, error } = await usePublicApi<PublicMapListResponse>("/public/meta/maps", {
  query: () => ({ mode: mode.value }),
});
if (error.value && !data.value) {
  throw createError({ statusCode: 503, statusMessage: "Statistiques indisponibles", fatal: true });
}

useSiteSeo({
  title: "Cartes HotS : meilleurs héros par champ de bataille",
  description:
    "Tous les champs de bataille de Heroes of the Storm : nombre de parties, durée moyenne et héros les plus performants sur chaque carte en partie classée.",
  path: publicPaths.maps,
  image: "/og/meta-cartes-index.png",
});
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(
  breadcrumbJsonLd(siteUrl, [
    { name: "Accueil", path: "/" },
    { name: "Méta", path: publicPaths.meta },
    { name: "Cartes", path: publicPaths.maps },
  ]),
);
</script>

<template>
  <div v-if="data" class="space-y-6">
    <header class="space-y-3">
      <nav aria-label="Fil d'Ariane" class="text-xs text-muted">
        <NuxtLink to="/" class="hover:text-foreground">Accueil</NuxtLink> /
        <NuxtLink :to="publicPaths.meta" class="hover:text-foreground">Méta</NuxtLink> / Cartes
      </nav>
      <h1 class="font-heading text-3xl font-semibold tracking-tight">Champs de bataille de Heroes of the Storm</h1>
      <p class="max-w-3xl text-muted">
        Choisis une carte pour voir les héros qui y gagnent le plus en partie classée, d'après les parties de la communauté.
      </p>
      <MetaModeTabs />
    </header>

    <ul class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      <li v-for="map in data.maps" :key="map.mapId">
        <NuxtLink :to="publicPaths.map(map.mapId)" class="group block overflow-hidden rounded-lg border border-border bg-surface transition-colors hover:border-brand">
          <MapsMapImage :map-id="map.mapId" :name="map.mapName" rounded="" />
          <div class="p-4">
            <h2 class="font-heading font-medium group-hover:text-brand">{{ map.mapName }}</h2>
            <p class="mt-1 text-sm text-muted">
              <template v-if="map.totalMatches > 0">
                {{ map.totalMatches }} parties · {{ formatDuration(map.avgDurationSeconds) }} en moyenne
              </template>
              <template v-else>Pas encore de partie dans ce mode</template>
            </p>
          </div>
        </NuxtLink>
      </li>
    </ul>

    <MetaSignupCta
      title="Tes meilleures cartes"
      text="Connecte-toi pour voir ton winrate sur chaque carte, tes héros les plus efficaces et l'impact de ton équipe sur les objectifs."
    />
  </div>
</template>
