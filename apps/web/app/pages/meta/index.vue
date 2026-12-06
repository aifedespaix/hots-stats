<script setup lang="ts">
import type { PublicMetaOverview } from "@hots-stats/shared-types";
import { PUBLIC_META_MIN_GAMES } from "@hots-stats/shared-types";

definePageMeta({ layout: "public" });

const { t, paths, number, date, gameMode } = usePublicI18n();
const mode = usePublicMode();
const { data, error } = await usePublicApi<PublicMetaOverview>("/public/meta/overview", {
  query: () => ({ mode: mode.value }),
});
if (error.value && !data.value) {
  throw createError({ statusCode: 503, statusMessage: t.value.errors.unavailable, fatal: true });
}

const patch = computed(() => (data.value?.latestGameVersion ? patchLabel(data.value.latestGameVersion) : null));

useSiteSeo({
  title: () => t.value.overview.title,
  description: () => t.value.overview.description(patch.value, data.value?.totalMatches ?? 0),
  path: () => paths.value.meta,
  image: "/og/meta-index.png",
});

const modeLabels = computed(() =>
  (data.value?.modes ?? []).map((entry) => ({ label: gameMode(entry.mode), matches: entry.matches })),
);
</script>

<template>
  <div v-if="data" class="space-y-10">
    <header class="space-y-3">
      <MetaBreadcrumbs :items="[{ name: t.crumbs.meta, path: paths.meta }]" />
      <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ t.overview.h1 }}</h1>
      <p class="max-w-3xl text-muted">
        {{ t.overview.intro }}
        <template v-if="patch">-- {{ t.overview.lastPatch }} <strong class="text-foreground">{{ patch }}</strong></template>.
        {{ t.overview.noPersonal }}
      </p>
      <MetaModeTabs />
    </header>

    <section aria-labelledby="totals-title">
      <h2 id="totals-title" class="sr-only">{{ t.overview.keyFigures }}</h2>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <UiStatTile :label="t.overview.matches" :value="number(data.totalMatches)" />
        <UiStatTile :label="t.overview.players" :value="number(data.totalPlayers)" />
        <UiStatTile :label="t.overview.heroesPlayed" :value="String(data.heroesPlayed)" />
        <UiStatTile :label="t.overview.avgDuration" :value="data.totalMatches > 0 ? formatDuration(data.avgDurationSeconds) : '-'" />
      </div>
      <p v-if="data.lastMatchAt" class="mt-2 text-xs text-muted">{{ t.overview.lastGame }} {{ date(data.lastMatchAt) }}</p>
    </section>

    <div class="grid gap-6 lg:grid-cols-2">
      <section aria-labelledby="popular-title" class="rounded-lg border border-border bg-surface p-5">
        <h2 id="popular-title" class="font-heading text-lg font-medium">{{ t.overview.mostPlayed }}</h2>
        <ol v-if="data.mostPlayed.length > 0" class="mt-3 space-y-2">
          <li v-for="hero in data.mostPlayed" :key="hero.heroId">
            <NuxtLink :to="paths.hero(hero.heroId)" class="flex items-center gap-3 rounded-md p-1.5 hover:bg-background">
              <HeroesHeroAvatar decorative :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="32" />
              <span class="flex-1 font-medium">{{ hero.heroName }}</span>
              <span class="font-mono text-sm text-muted">{{ t.overview.ofGames(formatPercent(hero.pickRate)) }}</span>
            </NuxtLink>
          </li>
        </ol>
        <p v-else class="mt-3 text-sm text-muted">{{ t.overview.noGames }}</p>
      </section>

      <section aria-labelledby="best-title" class="rounded-lg border border-border bg-surface p-5">
        <h2 id="best-title" class="font-heading text-lg font-medium">{{ t.overview.best }}</h2>
        <ol v-if="data.bestWinrates.length > 0" class="mt-3 space-y-2">
          <li v-for="hero in data.bestWinrates" :key="hero.heroId">
            <NuxtLink :to="paths.hero(hero.heroId)" class="flex items-center gap-3 rounded-md p-1.5 hover:bg-background">
              <HeroesHeroAvatar decorative :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="32" />
              <span class="flex-1 font-medium">{{ hero.heroName }}</span>
              <span class="font-mono text-sm" :class="TONE_TEXT_CLASS[winrateTone(hero.winrate)]">
                {{ formatPercent(hero.winrate) }}
              </span>
              <span class="w-20 text-right text-xs text-muted">{{ t.stat.gamesCount(hero.gamesPlayed) }}</span>
            </NuxtLink>
          </li>
        </ol>
        <p v-else class="mt-3 text-sm text-muted">{{ t.overview.notEnough(PUBLIC_META_MIN_GAMES) }}</p>
      </section>
    </div>

    <section v-if="modeLabels.length > 0" aria-labelledby="modes-title">
      <h2 id="modes-title" class="font-heading text-lg font-medium">{{ t.overview.byMode }}</h2>
      <ul class="mt-3 flex flex-wrap gap-2 text-sm">
        <li v-for="entry in modeLabels" :key="entry.label" class="rounded-full border border-border bg-surface px-3 py-1">
          {{ entry.label }} : <span class="font-mono">{{ entry.matches }}</span>
        </li>
      </ul>
    </section>

    <section aria-labelledby="explore-title" class="grid gap-4 sm:grid-cols-3">
      <h2 id="explore-title" class="sr-only">{{ t.overview.explore }}</h2>
      <NuxtLink :to="paths.heroes" class="rounded-lg border border-border bg-surface p-5 transition-colors hover:border-brand">
        <p class="font-heading text-lg font-medium">{{ t.overview.tierList }}</p>
        <p class="mt-1 text-sm text-muted">{{ t.overview.tierListText(data.heroesPlayed) }}</p>
      </NuxtLink>
      <NuxtLink :to="paths.maps" class="rounded-lg border border-border bg-surface p-5 transition-colors hover:border-brand">
        <p class="font-heading text-lg font-medium">{{ t.overview.byMap }}</p>
        <p class="mt-1 text-sm text-muted">{{ t.overview.byMapText }}</p>
      </NuxtLink>
      <NuxtLink :to="paths.patches" class="rounded-lg border border-border bg-surface p-5 transition-colors hover:border-brand">
        <p class="font-heading text-lg font-medium">{{ t.overview.patches }}</p>
        <p class="mt-1 text-sm text-muted">{{ t.overview.patchesText }}</p>
      </NuxtLink>
    </section>

    <MetaSignupCta />
  </div>
</template>
