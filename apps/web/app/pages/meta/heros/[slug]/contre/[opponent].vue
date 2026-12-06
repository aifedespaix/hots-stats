<script setup lang="ts">
import {
  PUBLIC_META_MIN_GAMES,
  type PublicHeroListResponse,
  type PublicHeroVersusResponse,
} from "@hots-stats/shared-types";
import { heroOgImage } from "~/utils/seo";

definePageMeta({ layout: "public" });

const route = useRoute();
const heroId = route.params.slug as string;
const opponentId = route.params.opponent as string;
const { t, paths, role: roleName } = usePublicI18n();
const mode = usePublicMode();

const [{ data, error }, { data: listData }] = await Promise.all([
  usePublicApi<PublicHeroVersusResponse>(`/public/meta/heroes/${heroId}/vs/${opponentId}`, {
    query: () => ({ mode: mode.value }),
  }),
  usePublicApi<PublicHeroListResponse>("/public/meta/heroes"),
]);
if (error.value?.statusCode === 404) {
  throw createError({ statusCode: 404, statusMessage: t.value.errors.matchup, fatal: true });
}
if (!data.value) throw createError({ statusCode: 503, statusMessage: t.value.errors.unavailable, fatal: true });

const hero = computed(() => data.value!.hero);
const opponent = computed(() => data.value!.opponent);
const matchup = computed(() => data.value!.matchup);
const games = computed(() => matchup.value?.gamesPlayed ?? 0);
const reliable = computed(() => games.value >= PUBLIC_META_MIN_GAMES);

// Colour by the gap to the hero's usual winrate (what the page is about), not the raw winrate.
const deltaTone = computed<Tone>(() => {
  const delta = matchup.value?.deltaWinrate ?? 0;
  if (!reliable.value || Math.abs(delta) < 0.02) return "default";
  return delta > 0 ? "success" : "danger";
});

const verdict = computed(() => {
  const m = matchup.value;
  if (!m || games.value === 0) return t.value.versus.never(hero.value.heroName, opponent.value.heroName);
  return t.value.versus.verdict(
    hero.value.heroName,
    opponent.value.heroName,
    formatPercent(m.winrate),
    games.value,
    Math.round(m.deltaWinrate * 100),
  );
});

// Every other hero, to jump to another matchup without going back.
const others = computed(() =>
  (listData.value?.heroes ?? [])
    .filter((h) => h.heroId !== heroId)
    .map((h) => ({ label: h.heroName, value: h.heroId })),
);
const picked = ref(opponentId);
watch(picked, (value) => {
  if (value && value !== opponentId) void navigateTo({ path: paths.value.versus(heroId, value), query: route.query });
});

useSiteSeo({
  title: () => t.value.versus.title(hero.value.heroName, opponent.value.heroName),
  description: () =>
    matchup.value && games.value > 0
      ? t.value.versus.description(
          hero.value.heroName,
          opponent.value.heroName,
          formatPercent(matchup.value.winrate),
          games.value,
          formatSignedPercent(matchup.value.deltaWinrate),
        )
      : t.value.versus.descriptionEmpty(hero.value.heroName, opponent.value.heroName),
  path: () => paths.value.versus(heroId, opponentId),
  image: heroOgImage(heroId),
  // A handful of games says nothing: reachable, not indexed (thousands of thin pages otherwise).
  index: () => reliable.value,
});
</script>

<template>
  <article class="space-y-8">
    <header class="space-y-4">
      <MetaBreadcrumbs
        :items="[
          { name: t.crumbs.heroes, path: paths.heroes },
          { name: hero.heroName, path: paths.hero(heroId) },
          { name: t.versus.crumb(opponent.heroName), path: paths.versus(heroId, opponentId) },
        ]"
      />
      <div class="flex flex-wrap items-center gap-4">
        <HeroesHeroAvatar :hero-id="heroId" :name="hero.heroName" :role="hero.heroRole" :size="64" ring />
        <span class="font-heading text-lg text-muted">{{ t.versus.vs }}</span>
        <HeroesHeroAvatar :hero-id="opponentId" :name="opponent.heroName" :role="opponent.heroRole" :size="64" ring />
      </div>
      <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ t.versus.h1(hero.heroName, opponent.heroName) }}</h1>
      <p class="max-w-3xl text-muted">{{ verdict }}</p>
      <p v-if="games > 0 && !reliable" class="text-xs text-muted">{{ t.versus.lowSample(PUBLIC_META_MIN_GAMES) }}</p>
      <div class="flex flex-wrap items-center gap-3">
        <MetaModeTabs />
        <USelectMenu
          v-model="picked"
          :items="others"
          value-key="value"
          :search-input="{ placeholder: t.versus.searchHero }"
          :aria-label="t.versus.pick"
          class="w-56"
        />
      </div>
    </header>

    <section v-if="matchup && games > 0" aria-labelledby="numbers-title">
      <h2 id="numbers-title" class="sr-only">{{ t.versus.numbers }}</h2>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <UiStatTile
          :label="t.stat.winrate"
          :value="formatPercent(matchup.winrate)"
          :tone="deltaTone"
          :sublabel="`${t.stat.vsUsual(formatSignedPercent(matchup.deltaWinrate))} (${formatPercent(data!.baselineWinrate)})`"
        />
        <UiStatTile :label="t.stat.games" :value="String(games)" />
        <UiStatTile :label="t.stat.kda" :value="matchup.kda.toFixed(2)" :sublabel="t.stat.vsUsual(formatSignedKda(matchup.deltaKda))" />
        <UiStatTile
          :label="t.stat.kp"
          :value="formatPercent(matchup.avgKillParticipation)"
          :sublabel="t.stat.vsUsual(formatSignedPercent(matchup.deltaKillParticipation))"
        />
      </div>
    </section>

    <section aria-labelledby="both-title" class="grid gap-4 sm:grid-cols-2">
      <h2 id="both-title" class="sr-only">{{ t.versus.both }}</h2>
      <NuxtLink
        v-for="side in [hero, opponent]"
        :key="side.heroId"
        :to="paths.hero(side.heroId)"
        class="flex items-center gap-4 rounded-lg border border-border bg-surface p-4 hover:border-brand"
      >
        <HeroesHeroAvatar decorative :hero-id="side.heroId" :name="side.heroName" :role="side.heroRole" :size="48" />
        <span class="min-w-0 flex-1">
          <span class="block font-medium">{{ side.heroName }}</span>
          <span class="block text-xs text-muted">
            {{ roleName(side.heroRole) }} ·
            <template v-if="side.gamesPlayed > 0">{{ t.versus.sideStats(formatPercent(side.winrate), side.gamesPlayed) }}</template>
            <template v-else>{{ t.versus.noGames }}</template>
          </span>
        </span>
        <span class="text-sm text-brand">{{ t.versus.talentsAndStats }} &rarr;</span>
      </NuxtLink>
    </section>

    <p class="text-sm">
      <NuxtLink :to="paths.versus(opponentId, heroId)" class="text-brand hover:underline">
        {{ t.versus.reverse(opponent.heroName) }}
      </NuxtLink>
    </p>

    <MetaSignupCta :title="t.versus.ctaTitle(opponent.heroName)" :text="t.versus.ctaText(opponent.heroName)" />
  </article>
</template>
