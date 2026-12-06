<script setup lang="ts">
import {
  PUBLIC_META_MIN_GAMES,
  type PublicHeroDetailResponse,
  type PublicHeroListResponse,
} from "@hots-stats/shared-types";
import type { HeroTalentFile } from "~/types/talents";
import { rolePageByRole } from "~/utils/publicRoles";
import { breadcrumbJsonLd, heroOgImage, publicPaths } from "~/utils/seo";

definePageMeta({ layout: "public" });

const route = useRoute();
const heroId = route.params.slug as string;
const mode = usePublicMode();

const [{ data, error }, { data: listData }] = await Promise.all([
  usePublicApi<PublicHeroDetailResponse>(`/public/meta/heroes/${heroId}`, { query: () => ({ mode: mode.value }) }),
  usePublicApi<PublicHeroListResponse>("/public/meta/heroes"),
]);
if (error.value?.statusCode === 404) {
  throw createError({ statusCode: 404, statusMessage: "Héros introuvable", fatal: true });
}
if (!data.value) {
  throw createError({ statusCode: 503, statusMessage: "Statistiques indisponibles", fatal: true });
}

const hero = computed(() => data.value!.hero);
const played = computed(() => hero.value.gamesPlayed > 0);
const reliable = computed(() => hero.value.gamesPlayed >= PUBLIC_META_MIN_GAMES);
const kda = computed(() => computeKdaRatio(hero.value.avgKills, hero.value.avgDeaths, hero.value.avgAssists));
const roleColors = computed(() => heroRoleColorClasses(hero.value.heroRole));

// Talent descriptions are rendered server-side here (unlike the dashboard,
// which loads them client-side on hover): they are this page's main
// indexable content, and must be in the HTML crawlers receive.
const talentFileName = heroTalentFileName(hero.value.heroName);
const { data: talentFile } = await useAsyncData(`talent-file-${talentFileName ?? heroId}`, () =>
  talentFileName
    ? $fetch<HeroTalentFile>(`/data/talents/${talentFileName}.json`, { query: { v: TALENT_INDEX.version } }).catch(
        () => null,
      )
    : Promise.resolve(null),
);

const tiers = TALENT_BUILD_TIERS;
function tierRows(tier: number) {
  return talentTreeRows(talentFile.value, data.value?.talents ?? [], tier);
}
/** Most-picked talent of each tier, for the "build populaire" summary. */
const popularBuild = computed(() =>
  tiers
    .map((tier) => {
      const best = [...(data.value?.talents ?? [])].filter((t) => t.tier === tier).sort((a, b) => b.pickRate - a.pickRate)[0];
      return best ? { tier, talentId: best.talentId, pickRate: best.pickRate } : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null),
);
const popularBuildCode = computed(() =>
  talentFile.value && popularBuild.value.length === tiers.length
    ? encodeTalentBuild(talentFile.value, popularBuild.value)
    : null,
);

const sameRole = computed(() =>
  (listData.value?.heroes ?? [])
    .filter((h) => h.heroRole === hero.value.heroRole && h.heroId !== heroId)
    .sort((a, b) => b.gamesPlayed - a.gamesPlayed || a.heroName.localeCompare(b.heroName))
    .slice(0, 8),
);

const rolePage = computed(() => rolePageByRole(hero.value.heroRole));
const patch = patchLabel(TALENT_INDEX.version);
const roleLabel = computed(() => formatHeroRole(hero.value.heroRole).toLowerCase());
const summary = computed(() =>
  played.value
    ? `${hero.value.heroName} (${roleLabel.value}) affiche ${formatPercent(hero.value.winrate)} de victoires sur ${hero.value.gamesPlayed} parties de la communauté, et est joué dans ${formatPercent(hero.value.pickRate)} des parties.`
    : `Aucune partie de ${hero.value.heroName} n'a encore été analysée dans ce mode : retrouve ci-dessous tous ses talents du patch ${patch}.`,
);

useSiteSeo({
  title: () => `${hero.value.heroName} : stats, talents et build (HotS)`,
  description: () =>
    `${hero.value.heroName} sur Heroes of the Storm : ${played.value ? `${formatPercent(hero.value.winrate)} de winrate sur ${hero.value.gamesPlayed} parties, ` : ""}talents du patch ${patch} expliqués en français, build populaire, meilleurs et pires matchups.`,
  path: publicPaths.hero(heroId),
  image: heroOgImage(heroId),
});
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(() =>
  breadcrumbJsonLd(siteUrl, [
    { name: "Accueil", path: "/" },
    { name: "Héros", path: publicPaths.heroes },
    { name: hero.value.heroName, path: publicPaths.hero(heroId) },
  ]),
);
</script>

<template>
  <article class="space-y-10">
    <header class="space-y-4">
      <nav aria-label="Fil d'Ariane" class="text-xs text-muted">
        <NuxtLink to="/" class="hover:text-foreground">Accueil</NuxtLink> /
        <NuxtLink :to="publicPaths.heroes" class="hover:text-foreground">Héros</NuxtLink> / {{ hero.heroName }}
      </nav>
      <div class="flex flex-wrap items-center gap-4">
        <HeroesHeroAvatar :hero-id="heroId" :name="hero.heroName" :role="hero.heroRole" :size="80" ring />
        <div>
          <p
            v-if="hero.heroRole"
            class="mb-1.5 inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
            :class="[roleColors.tint, roleColors.text]"
          >
            {{ formatHeroRole(hero.heroRole) }}
          </p>
          <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ hero.heroName }} : statistiques et talents</h1>
        </div>
      </div>
      <p class="max-w-3xl text-muted">{{ summary }}</p>
      <MetaModeTabs />
    </header>

    <section v-if="played" aria-labelledby="stats-title">
      <h2 id="stats-title" class="sr-only">Statistiques de {{ hero.heroName }}</h2>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <UiStatTile
          label="Winrate"
          :value="formatPercent(hero.winrate)"
          :tone="sampledWinrateTone(hero.winrate, hero.gamesPlayed)"
          :sublabel="reliable ? undefined : 'Échantillon faible'"
        />
        <UiStatTile label="Parties" :value="String(hero.gamesPlayed)" />
        <UiStatTile label="Popularité" :value="formatPercent(hero.pickRate)" sublabel="des parties" />
        <UiStatTile label="KDA" :value="formatKda(kda)" :sublabel="`${formatAvg(hero.avgKills)} / ${formatAvg(hero.avgDeaths)} / ${formatAvg(hero.avgAssists)}`" />
        <UiStatTile label="Participation aux kills" :value="formatPercent(hero.avgKillParticipation)" />
      </div>
    </section>

    <section v-if="popularBuild.length > 0" aria-labelledby="build-title" class="rounded-lg border border-border bg-surface p-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="build-title" class="font-heading text-lg font-medium">Build le plus joué</h2>
        <code v-if="popularBuildCode?.complete" class="rounded bg-background px-2 py-1 font-mono text-xs" title="Colle ce code dans le chat du jeu">
          {{ popularBuildCode.code }}
        </code>
      </div>
      <ol class="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <li v-for="pick in popularBuild" :key="pick.tier" class="flex items-center gap-2 text-sm">
          <span class="w-10 shrink-0 font-mono text-xs text-muted">Niv. {{ pick.tier }}</span>
          <UiTalentLabel :talent-name="pick.talentId" :hero-name="hero.heroName" :size="22" />
        </li>
      </ol>
    </section>

    <section aria-labelledby="talents-title">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="talents-title" class="font-heading text-xl font-medium">Talents de {{ hero.heroName }} (patch {{ patch }})</h2>
        <TalentLanguageToggle />
      </div>
      <div class="grid gap-4 md:grid-cols-2">
        <section v-for="tier in tiers" :key="tier" class="rounded-lg border border-border bg-surface p-4" :aria-label="`Talents de niveau ${tier}`">
          <h3 class="mb-2 font-heading text-sm font-medium text-muted">Niveau {{ tier }}</h3>
          <p v-if="tierRows(tier).length === 0" class="text-sm text-muted">Aucune donnée.</p>
          <ul v-else class="space-y-3">
            <li v-for="row in tierRows(tier)" :key="row.talentId" class="text-sm">
              <div class="flex items-center justify-between gap-2">
                <UiTalentLabel :talent-name="row.talentId" :hero-name="hero.heroName" />
                <span v-if="row.stats" class="flex shrink-0 gap-3 font-mono text-xs text-muted">
                  <span>{{ formatPercent(row.stats.pickRate) }} pick</span>
                  <span :class="TONE_TEXT_CLASS[winrateTone(row.stats.winrate)]">{{ formatPercent(row.stats.winrate) }} win</span>
                </span>
              </div>
              <!-- eslint-disable-next-line vue/no-v-html -- safe HTML generated by scripts/sync-talent-details.ts -->
              <p v-if="row.talent" class="mt-1 text-xs leading-relaxed text-muted" v-html="row.talent.short.fr" />
              <NuxtLink
                v-if="row.talent?.changedIn"
                :to="publicPaths.patch(patchLabel(row.talent.changedIn))"
                class="mt-1 inline-block rounded bg-brand/10 px-1.5 py-px text-[10px] text-brand hover:underline"
              >
                modifié au patch {{ patchLabel(row.talent.changedIn) }}
              </NuxtLink>
            </li>
          </ul>
        </section>
      </div>
    </section>

    <section v-if="played" aria-labelledby="matchups-title">
      <h2 id="matchups-title" class="mb-3 font-heading text-xl font-medium">Matchups de {{ hero.heroName }}</h2>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <HeroesHeroMatchupList
          title="Meilleurs matchups"
          tone="success"
          :entries="data!.matchups.bestMatchups"
          :link-for="(entry) => publicPaths.versus(heroId, entry.heroId)"
          empty-message="Pas encore assez de parties pour dégager un matchup fiable."
        />
        <HeroesHeroMatchupList
          title="Pires matchups"
          tone="danger"
          :entries="data!.matchups.worstMatchups"
          :link-for="(entry) => publicPaths.versus(heroId, entry.heroId)"
          empty-message="Pas encore assez de parties pour dégager une faiblesse fiable."
        />
      </div>
    </section>

    <section v-if="data!.opponents.length > 0" aria-labelledby="opponents-title">
      <h2 id="opponents-title" class="font-heading text-xl font-medium">{{ hero.heroName }} contre chaque héros</h2>
      <p class="mt-1 text-sm text-muted">
        Winrate de {{ hero.heroName }} quand ce héros est dans l'équipe adverse, comparé à son winrate habituel
        ({{ formatPercent(data!.matchups.baselineWinrate) }}). Adversaires rencontrés au moins {{ PUBLIC_META_MIN_GAMES }} fois.
      </p>
      <ul class="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="entry in data!.opponents" :key="entry.heroId">
          <NuxtLink
            :to="publicPaths.versus(heroId, entry.heroId)"
            class="flex items-center gap-3 rounded-lg border border-border bg-surface p-2.5 text-sm hover:border-brand"
          >
            <HeroesHeroAvatar :hero-id="entry.heroId" :name="entry.heroName" :role="entry.heroRole" :size="28" />
            <span class="min-w-0 flex-1 truncate">contre {{ entry.heroName }}</span>
            <span class="font-mono text-xs" :class="entry.deltaWinrate >= 0 ? 'text-success' : 'text-danger'">
              {{ formatSignedPercent(entry.deltaWinrate) }}
            </span>
            <span class="w-16 text-right font-mono text-xs text-muted">{{ entry.gamesPlayed }} p.</span>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section v-if="data!.maps.length > 0" aria-labelledby="maps-title">
      <h2 id="maps-title" class="mb-3 font-heading text-xl font-medium">{{ hero.heroName }} par carte</h2>
      <ul class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="map in data!.maps" :key="map.mapId">
          <NuxtLink :to="publicPaths.map(map.mapId)" class="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3 text-sm hover:border-brand">
            <span class="font-medium">{{ map.mapName }}</span>
            <span class="flex gap-3 font-mono text-xs">
              <span class="text-muted">{{ map.gamesPlayed }} parties</span>
              <span :class="TONE_TEXT_CLASS[sampledWinrateTone(map.winrate, map.gamesPlayed)]">{{ formatPercent(map.winrate) }}</span>
            </span>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section v-if="sameRole.length > 0" aria-labelledby="related-title">
      <div class="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="related-title" class="font-heading text-xl font-medium">Autres héros : {{ roleLabel }}</h2>
        <UiArrowLink v-if="rolePage" :to="publicPaths.role(rolePage.slug)">Meilleurs {{ rolePage.plural }}</UiArrowLink>
      </div>
      <ul class="flex flex-wrap gap-2">
        <li v-for="other in sameRole" :key="other.heroId">
          <NuxtLink :to="publicPaths.hero(other.heroId)" class="flex items-center gap-2 rounded-full border border-border bg-surface py-1 pl-1 pr-3 text-sm hover:border-brand">
            <HeroesHeroAvatar :hero-id="other.heroId" :name="other.heroName" :role="other.heroRole" :size="24" />
            {{ other.heroName }}
          </NuxtLink>
        </li>
      </ul>
    </section>

    <MetaSignupCta
      :title="`Ton winrate sur ${hero.heroName}`"
      :text="`Connecte-toi pour comparer tes parties de ${hero.heroName} à la communauté : tes talents gagnants, tes pires matchups et ta progression.`"
    />
  </article>
</template>
