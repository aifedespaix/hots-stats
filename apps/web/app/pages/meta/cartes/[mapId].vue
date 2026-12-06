<script setup lang="ts">
import { MAP_META_MIN_GAMES, type PublicMapDetailResponse } from "@hots-stats/shared-types";
import { mapOgImage } from "~/utils/seo";

definePageMeta({ layout: "public" });

const route = useRoute();
const mapId = route.params.mapId as string;
const { t, paths, kda } = usePublicI18n();

const { data, error } = await usePublicApi<PublicMapDetailResponse>(`/public/meta/maps/${mapId}`);
if (error.value?.statusCode === 404) {
  throw createError({ statusCode: 404, statusMessage: t.value.errors.map, fatal: true });
}
if (!data.value) {
  throw createError({ statusCode: 503, statusMessage: t.value.errors.unavailable, fatal: true });
}

const map = computed(() => data.value!.map);
const top = computed(() => data.value!.metaHeroes.slice(0, 3).map((hero) => hero.heroName));

useSiteSeo({
  title: () => t.value.map.title(map.value.mapName),
  description: () => t.value.map.description(map.value.mapName, top.value, data.value!.rankedMatches),
  path: () => paths.value.map(mapId),
  image: mapOgImage(mapId),
  // An unplayed map is a thin page: kept reachable, not indexed.
  index: () => map.value.totalMatches > 0,
});
</script>

<template>
  <article class="space-y-8">
    <header class="space-y-4">
      <MetaBreadcrumbs
        :items="[
          { name: t.crumbs.maps, path: paths.maps },
          { name: map.mapName, path: paths.map(mapId) },
        ]"
      />
      <div class="grid gap-6 md:grid-cols-[2fr_3fr] md:items-center">
        <MapsMapImage :map-id="mapId" :name="map.mapName" />
        <div class="space-y-3">
          <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ t.map.h1(map.mapName) }}</h1>
          <p class="text-muted">
            <template v-if="map.totalMatches > 0">
              {{ t.map.intro(map.totalMatches, map.mapName, data!.rankedMatches, formatDuration(map.avgDurationSeconds)) }}
            </template>
            <template v-else>{{ t.map.none(map.mapName) }}</template>
          </p>
        </div>
      </div>
    </header>

    <section aria-labelledby="meta-title">
      <h2 id="meta-title" class="font-heading text-xl font-medium">{{ t.map.metaTitle }}</h2>
      <p class="mt-1 text-sm text-muted">{{ t.map.metaText(MAP_META_MIN_GAMES) }}</p>
      <div v-if="data!.metaHeroes.length > 0" class="mt-4 overflow-x-auto rounded-lg border border-border">
        <table class="w-full min-w-[520px] text-sm">
          <thead class="bg-surface text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" class="px-3 py-2.5">#</th>
              <th scope="col" class="px-3 py-2.5">{{ t.table.hero }}</th>
              <th scope="col" class="px-3 py-2.5 text-right">{{ t.table.games }}</th>
              <th scope="col" class="px-3 py-2.5 text-right">{{ t.table.popularity }}</th>
              <th scope="col" class="px-3 py-2.5 text-right">{{ t.table.winrate }}</th>
              <th scope="col" class="px-3 py-2.5 text-right">{{ t.table.kda }}</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(hero, index) in data!.metaHeroes" :key="hero.heroId" class="border-t border-border">
              <td class="px-3 py-2 font-mono text-muted">{{ index + 1 }}</td>
              <th scope="row" class="px-3 py-2 text-left font-normal">
                <NuxtLink :to="paths.hero(hero.heroId)" class="flex items-center gap-2.5 hover:text-brand">
                  <HeroesHeroAvatar decorative :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="28" />
                  <span class="font-medium">{{ hero.heroName }}</span>
                </NuxtLink>
              </th>
              <td class="px-3 py-2 text-right font-mono">{{ hero.gamesPlayed }}</td>
              <td class="px-3 py-2 text-right font-mono">{{ formatPercent(hero.pickRate) }}</td>
              <td class="px-3 py-2 text-right font-mono" :class="TONE_TEXT_CLASS[winrateTone(hero.winrate)]">{{ formatPercent(hero.winrate) }}</td>
              <td class="px-3 py-2 text-right font-mono">{{ kda(computeKdaRatio(hero.avgKills, hero.avgDeaths, hero.avgAssists)) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="mt-4 rounded-lg border border-border bg-surface p-4 text-sm text-muted">{{ t.map.notEnough }}</p>
    </section>

    <MetaSignupCta :title="t.map.ctaTitle(map.mapName)" :text="t.map.ctaText" />
  </article>
</template>
