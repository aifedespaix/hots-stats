<script setup lang="ts">
import { MAP_META_MIN_GAMES, type PublicMapDetailResponse } from "@hots-stats/shared-types";
import { breadcrumbJsonLd, publicPaths } from "~/utils/seo";

definePageMeta({ layout: "public" });

const route = useRoute();
const mapId = route.params.mapId as string;

const { data, error } = await usePublicApi<PublicMapDetailResponse>(`/public/meta/maps/${mapId}`);
if (error.value?.statusCode === 404) {
  throw createError({ statusCode: 404, statusMessage: "Carte introuvable", fatal: true });
}
if (!data.value) {
  throw createError({ statusCode: 503, statusMessage: "Statistiques indisponibles", fatal: true });
}

const map = computed(() => data.value!.map);
const top = computed(() => data.value!.metaHeroes.slice(0, 3).map((hero) => hero.heroName));

useSiteSeo({
  title: () => `${map.value.mapName} : meilleurs héros (HotS)`,
  description: () =>
    top.value.length > 0
      ? `Meilleurs héros sur ${map.value.mapName} (Heroes of the Storm) en partie classée : ${top.value.join(", ")}... Winrate, popularité et KDA sur ${data.value!.rankedMatches} parties.`
      : `${map.value.mapName} sur Heroes of the Storm : statistiques de la communauté, durée moyenne des parties et meilleurs héros en partie classée.`,
  path: publicPaths.map(mapId),
  image: `/images/maps/thumb/${mapId}.webp`,
  // An unplayed map is a thin page: kept reachable, not indexed.
  index: () => map.value.totalMatches > 0,
});
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(() =>
  breadcrumbJsonLd(siteUrl, [
    { name: "Accueil", path: "/" },
    { name: "Cartes", path: publicPaths.maps },
    { name: map.value.mapName, path: publicPaths.map(mapId) },
  ]),
);
</script>

<template>
  <article class="space-y-8">
    <header class="space-y-4">
      <nav aria-label="Fil d'Ariane" class="text-xs text-muted">
        <NuxtLink to="/" class="hover:text-foreground">Accueil</NuxtLink> /
        <NuxtLink :to="publicPaths.maps" class="hover:text-foreground">Cartes</NuxtLink> / {{ map.mapName }}
      </nav>
      <div class="grid gap-6 md:grid-cols-[2fr_3fr] md:items-center">
        <MapsMapImage :map-id="mapId" :name="map.mapName" />
        <div class="space-y-3">
          <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ map.mapName }} : meilleurs héros</h1>
          <p class="text-muted">
            <template v-if="map.totalMatches > 0">
              {{ map.totalMatches }} parties analysées sur {{ map.mapName }}, dont {{ data!.rankedMatches }} en partie
              classée, pour une durée moyenne de {{ formatDuration(map.avgDurationSeconds) }}.
            </template>
            <template v-else>Aucune partie sur {{ map.mapName }} n'a encore été analysée.</template>
          </p>
        </div>
      </div>
    </header>

    <section aria-labelledby="meta-title">
      <h2 id="meta-title" class="font-heading text-xl font-medium">Héros les plus performants en partie classée</h2>
      <p class="mt-1 text-sm text-muted">
        Classés par winrate « prudent » (borne basse de Wilson) : un héros à 3 victoires sur 3 ne passe pas devant un
        héros à 58 % sur 40 parties. Minimum {{ MAP_META_MIN_GAMES }} parties par héros.
      </p>
      <div v-if="data!.metaHeroes.length > 0" class="mt-4 overflow-x-auto rounded-lg border border-border">
        <table class="w-full min-w-[520px] text-sm">
          <thead class="bg-surface text-left text-xs uppercase tracking-wide text-muted">
            <tr>
              <th scope="col" class="px-3 py-2.5">#</th>
              <th scope="col" class="px-3 py-2.5">Héros</th>
              <th scope="col" class="px-3 py-2.5 text-right">Parties</th>
              <th scope="col" class="px-3 py-2.5 text-right">Popularité</th>
              <th scope="col" class="px-3 py-2.5 text-right">Winrate</th>
              <th scope="col" class="px-3 py-2.5 text-right">KDA</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(hero, index) in data!.metaHeroes" :key="hero.heroId" class="border-t border-border">
              <td class="px-3 py-2 font-mono text-muted">{{ index + 1 }}</td>
              <th scope="row" class="px-3 py-2 text-left font-normal">
                <NuxtLink :to="publicPaths.hero(hero.heroId)" class="flex items-center gap-2.5 hover:text-brand">
                  <HeroesHeroAvatar :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="28" />
                  <span class="font-medium">{{ hero.heroName }}</span>
                </NuxtLink>
              </th>
              <td class="px-3 py-2 text-right font-mono">{{ hero.gamesPlayed }}</td>
              <td class="px-3 py-2 text-right font-mono">{{ formatPercent(hero.pickRate) }}</td>
              <td class="px-3 py-2 text-right font-mono" :class="TONE_TEXT_CLASS[winrateTone(hero.winrate)]">{{ formatPercent(hero.winrate) }}</td>
              <td class="px-3 py-2 text-right font-mono">{{ formatKda(computeKdaRatio(hero.avgKills, hero.avgDeaths, hero.avgAssists)) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="mt-4 rounded-lg border border-border bg-surface p-4 text-sm text-muted">
        Pas encore assez de parties classées sur cette carte pour établir un classement fiable.
      </p>
    </section>

    <MetaSignupCta
      :title="`Ton winrate sur ${map.mapName}`"
      text="Connecte-toi pour voir tes propres résultats sur cette carte : tes meilleurs héros, l'impact de ton équipe sur les objectifs et tes axes de progression."
    />
  </article>
</template>
