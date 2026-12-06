<script setup lang="ts">
import type { PublicMetaOverview } from "@hots-stats/shared-types";
import { breadcrumbJsonLd, publicPaths } from "~/utils/seo";

definePageMeta({ layout: "public" });

const mode = usePublicMode();
const { data, error } = await usePublicApi<PublicMetaOverview>("/public/meta/overview", {
  query: () => ({ mode: mode.value }),
});
if (error.value && !data.value) {
  throw createError({ statusCode: 503, statusMessage: "Statistiques indisponibles", fatal: true });
}

const patch = computed(() => (data.value?.latestGameVersion ? patchLabel(data.value.latestGameVersion) : null));

useSiteSeo({
  title: "Méta HotS : statistiques de la communauté",
  description: () =>
    `Méta Heroes of the Storm${patch.value ? ` (patch ${patch.value})` : ""} : héros les plus joués, meilleurs winrates, durée des parties, calculés sur ${data.value?.totalMatches ?? 0} parties réelles de la communauté.`,
  path: publicPaths.meta,
  image: "/og/meta-index.png",
});
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(
  breadcrumbJsonLd(siteUrl, [
    { name: "Accueil", path: "/" },
    { name: "Méta", path: publicPaths.meta },
  ]),
);

const modeLabels = computed(() =>
  (data.value?.modes ?? []).map((entry) => ({ label: formatGameMode(entry.mode), matches: entry.matches })),
);
</script>

<template>
  <div v-if="data" class="space-y-10">
    <header class="space-y-3">
      <h1 class="font-heading text-3xl font-semibold tracking-tight">Méta Heroes of the Storm</h1>
      <p class="max-w-3xl text-muted">
        Statistiques calculées automatiquement sur toutes les parties envoyées par les joueurs de HotS Analytics
        <template v-if="patch">-- dernier patch vu : <strong class="text-foreground">{{ patch }}</strong></template>.
        Aucune donnée personnelle : uniquement des agrégats.
      </p>
      <MetaModeTabs />
    </header>

    <section aria-labelledby="totals-title">
      <h2 id="totals-title" class="sr-only">Chiffres clés</h2>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <UiStatTile label="Parties analysées" :value="data.totalMatches.toLocaleString('fr-FR')" />
        <UiStatTile label="Joueurs rencontrés" :value="data.totalPlayers.toLocaleString('fr-FR')" />
        <UiStatTile label="Héros joués" :value="String(data.heroesPlayed)" />
        <UiStatTile label="Durée moyenne" :value="data.totalMatches > 0 ? formatDuration(data.avgDurationSeconds) : '-'" />
      </div>
      <p v-if="data.lastMatchAt" class="mt-2 text-xs text-muted">Dernière partie : {{ formatDate(data.lastMatchAt) }}</p>
    </section>

    <div class="grid gap-6 lg:grid-cols-2">
      <section aria-labelledby="popular-title" class="rounded-lg border border-border bg-surface p-5">
        <h2 id="popular-title" class="font-heading text-lg font-medium">Héros les plus joués</h2>
        <ol v-if="data.mostPlayed.length > 0" class="mt-3 space-y-2">
          <li v-for="hero in data.mostPlayed" :key="hero.heroId">
            <NuxtLink :to="publicPaths.hero(hero.heroId)" class="flex items-center gap-3 rounded-md p-1.5 hover:bg-background">
              <HeroesHeroAvatar :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="32" />
              <span class="flex-1 font-medium">{{ hero.heroName }}</span>
              <span class="font-mono text-sm text-muted">{{ formatPercent(hero.pickRate) }} des parties</span>
            </NuxtLink>
          </li>
        </ol>
        <p v-else class="mt-3 text-sm text-muted">Pas encore de partie dans ce mode.</p>
      </section>

      <section aria-labelledby="best-title" class="rounded-lg border border-border bg-surface p-5">
        <h2 id="best-title" class="font-heading text-lg font-medium">Meilleurs winrates</h2>
        <ol v-if="data.bestWinrates.length > 0" class="mt-3 space-y-2">
          <li v-for="hero in data.bestWinrates" :key="hero.heroId">
            <NuxtLink :to="publicPaths.hero(hero.heroId)" class="flex items-center gap-3 rounded-md p-1.5 hover:bg-background">
              <HeroesHeroAvatar :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="32" />
              <span class="flex-1 font-medium">{{ hero.heroName }}</span>
              <span class="font-mono text-sm" :class="TONE_TEXT_CLASS[winrateTone(hero.winrate)]">
                {{ formatPercent(hero.winrate) }}
              </span>
              <span class="w-20 text-right text-xs text-muted">{{ hero.gamesPlayed }} parties</span>
            </NuxtLink>
          </li>
        </ol>
        <p v-else class="mt-3 text-sm text-muted">
          Pas encore assez de parties : un héros doit en compter au moins 20 pour être classé.
        </p>
      </section>
    </div>

    <section v-if="modeLabels.length > 0" aria-labelledby="modes-title">
      <h2 id="modes-title" class="font-heading text-lg font-medium">Répartition par mode de jeu</h2>
      <ul class="mt-3 flex flex-wrap gap-2 text-sm">
        <li v-for="entry in modeLabels" :key="entry.label" class="rounded-full border border-border bg-surface px-3 py-1">
          {{ entry.label }} : <span class="font-mono">{{ entry.matches }}</span>
        </li>
      </ul>
    </section>

    <section aria-labelledby="explore-title" class="grid gap-4 sm:grid-cols-3">
      <h2 id="explore-title" class="sr-only">Explorer</h2>
      <NuxtLink :to="publicPaths.heroes" class="rounded-lg border border-border bg-surface p-5 transition-colors hover:border-brand">
        <p class="font-heading text-lg font-medium">Tier list des héros</p>
        <p class="mt-1 text-sm text-muted">Winrate, popularité, KDA et participation aux kills des {{ data.heroesPlayed }} héros joués.</p>
      </NuxtLink>
      <NuxtLink :to="publicPaths.maps" class="rounded-lg border border-border bg-surface p-5 transition-colors hover:border-brand">
        <p class="font-heading text-lg font-medium">Héros par carte</p>
        <p class="mt-1 text-sm text-muted">Les héros qui gagnent le plus sur chaque champ de bataille en partie classée.</p>
      </NuxtLink>
      <NuxtLink :to="publicPaths.patches" class="rounded-lg border border-border bg-surface p-5 transition-colors hover:border-brand">
        <p class="font-heading text-lg font-medium">Talents modifiés par patch</p>
        <p class="mt-1 text-sm text-muted">Ce qui a changé à chaque mise à jour, héros par héros, avec les descriptions en français.</p>
      </NuxtLink>
    </section>

    <MetaSignupCta />
  </div>
</template>
