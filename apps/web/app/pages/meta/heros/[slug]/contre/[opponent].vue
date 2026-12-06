<script setup lang="ts">
import {
  PUBLIC_META_MIN_GAMES,
  type PublicHeroListResponse,
  type PublicHeroVersusResponse,
} from "@hots-stats/shared-types";
import { breadcrumbJsonLd, heroOgImage, publicPaths } from "~/utils/seo";

definePageMeta({ layout: "public" });

const route = useRoute();
const heroId = route.params.slug as string;
const opponentId = route.params.opponent as string;
const mode = usePublicMode();

const [{ data, error }, { data: listData }] = await Promise.all([
  usePublicApi<PublicHeroVersusResponse>(`/public/meta/heroes/${heroId}/vs/${opponentId}`, {
    query: () => ({ mode: mode.value }),
  }),
  usePublicApi<PublicHeroListResponse>("/public/meta/heroes"),
]);
if (error.value?.statusCode === 404) {
  throw createError({ statusCode: 404, statusMessage: "Matchup introuvable", fatal: true });
}
if (!data.value) throw createError({ statusCode: 503, statusMessage: "Statistiques indisponibles", fatal: true });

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
  if (!m || games.value === 0) return `${hero.value.heroName} n'a pas encore affronté ${opponent.value.heroName} dans les parties analysées.`;
  const delta = Math.round(m.deltaWinrate * 100);
  const side =
    Math.abs(delta) < 2
      ? `ce matchup ne change presque rien à ses chances`
      : delta > 0
        ? `${hero.value.heroName} gagne ${delta} points de winrate de plus que d'habitude`
        : `${hero.value.heroName} perd ${-delta} points de winrate par rapport à d'habitude`;
  return `Face à ${opponent.value.heroName}, ${hero.value.heroName} gagne ${formatPercent(m.winrate)} de ses parties (${games.value} parties) : ${side}.`;
});

// Every other hero, to jump to another matchup without going back.
const others = computed(() =>
  (listData.value?.heroes ?? [])
    .filter((h) => h.heroId !== heroId)
    .map((h) => ({ label: h.heroName, value: h.heroId })),
);
const picked = ref(opponentId);
watch(picked, (value) => {
  if (value && value !== opponentId) void navigateTo({ path: publicPaths.versus(heroId, value), query: route.query });
});

useSiteSeo({
  title: () => `${hero.value.heroName} contre ${opponent.value.heroName} (HotS)`,
  description: () =>
    matchup.value && games.value > 0
      ? `${hero.value.heroName} contre ${opponent.value.heroName} sur Heroes of the Storm : ${formatPercent(matchup.value.winrate)} de victoires sur ${games.value} parties (${formatSignedPercent(matchup.value.deltaWinrate)} par rapport à son winrate habituel), KDA et participation aux kills.`
      : `${hero.value.heroName} contre ${opponent.value.heroName} sur Heroes of the Storm : statistiques du matchup d'après les parties de la communauté.`,
  path: publicPaths.versus(heroId, opponentId),
  image: heroOgImage(heroId),
  // A handful of games says nothing: reachable, not indexed (thousands of thin pages otherwise).
  index: () => reliable.value,
});
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(() =>
  breadcrumbJsonLd(siteUrl, [
    { name: "Héros", path: publicPaths.heroes },
    { name: hero.value.heroName, path: publicPaths.hero(heroId) },
    { name: `Contre ${opponent.value.heroName}`, path: publicPaths.versus(heroId, opponentId) },
  ]),
);
</script>

<template>
  <article class="space-y-8">
    <header class="space-y-4">
      <nav aria-label="Fil d'Ariane" class="text-xs text-muted">
        <NuxtLink :to="publicPaths.heroes" class="hover:text-foreground">Héros</NuxtLink> /
        <NuxtLink :to="publicPaths.hero(heroId)" class="hover:text-foreground">{{ hero.heroName }}</NuxtLink> /
        contre {{ opponent.heroName }}
      </nav>
      <div class="flex flex-wrap items-center gap-4">
        <HeroesHeroAvatar :hero-id="heroId" :name="hero.heroName" :role="hero.heroRole" :size="64" ring />
        <span class="font-heading text-lg text-muted">contre</span>
        <HeroesHeroAvatar :hero-id="opponentId" :name="opponent.heroName" :role="opponent.heroRole" :size="64" ring />
      </div>
      <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ hero.heroName }} contre {{ opponent.heroName }}</h1>
      <p class="max-w-3xl text-muted">{{ verdict }}</p>
      <p v-if="games > 0 && !reliable" class="text-xs text-muted">
        Échantillon faible (moins de {{ PUBLIC_META_MIN_GAMES }} parties) : à prendre avec prudence.
      </p>
      <div class="flex flex-wrap items-center gap-3">
        <MetaModeTabs />
        <USelectMenu
          v-model="picked"
          :items="others"
          value-key="value"
          :search-input="{ placeholder: 'Chercher un héros' }"
          aria-label="Changer d'adversaire"
          class="w-56"
        />
      </div>
    </header>

    <section v-if="matchup && games > 0" aria-labelledby="numbers-title">
      <h2 id="numbers-title" class="sr-only">Statistiques du matchup</h2>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <UiStatTile
          label="Winrate"
          :value="formatPercent(matchup.winrate)"
          :tone="deltaTone"
          :sublabel="`${formatSignedPercent(matchup.deltaWinrate)} vs habituel (${formatPercent(data!.baselineWinrate)})`"
        />
        <UiStatTile label="Parties" :value="String(games)" />
        <UiStatTile label="KDA" :value="matchup.kda.toFixed(2)" :sublabel="`${formatSignedKda(matchup.deltaKda)} vs habituel`" />
        <UiStatTile
          label="Participation aux kills"
          :value="formatPercent(matchup.avgKillParticipation)"
          :sublabel="`${formatSignedPercent(matchup.deltaKillParticipation)} vs habituel`"
        />
      </div>
    </section>

    <section aria-labelledby="both-title" class="grid gap-4 sm:grid-cols-2">
      <h2 id="both-title" class="sr-only">Les deux héros</h2>
      <NuxtLink
        v-for="side in [hero, opponent]"
        :key="side.heroId"
        :to="publicPaths.hero(side.heroId)"
        class="flex items-center gap-4 rounded-lg border border-border bg-surface p-4 hover:border-brand"
      >
        <HeroesHeroAvatar :hero-id="side.heroId" :name="side.heroName" :role="side.heroRole" :size="48" />
        <span class="min-w-0 flex-1">
          <span class="block font-medium">{{ side.heroName }}</span>
          <span class="block text-xs text-muted">
            {{ formatHeroRole(side.heroRole) }} ·
            <template v-if="side.gamesPlayed > 0">{{ formatPercent(side.winrate) }} de victoires sur {{ side.gamesPlayed }} parties</template>
            <template v-else>pas encore de partie</template>
          </span>
        </span>
        <span class="text-sm text-brand">Talents et stats &rarr;</span>
      </NuxtLink>
    </section>

    <p class="text-sm">
      <NuxtLink :to="publicPaths.versus(opponentId, heroId)" class="text-brand hover:underline">
        Voir le matchup du point de vue de {{ opponent.heroName }}
      </NuxtLink>
    </p>

    <MetaSignupCta
      :title="`Et toi, contre ${opponent.heroName} ?`"
      :text="`Connecte-toi pour voir tes propres résultats face à ${opponent.heroName}, et les adversaires qui te posent le plus de problèmes.`"
    />
  </article>
</template>
