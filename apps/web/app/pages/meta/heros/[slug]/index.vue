<script setup lang="ts">
import {
  PUBLIC_META_MIN_GAMES,
  type PublicHeroDetailResponse,
  type PublicHeroListResponse,
} from "@hots-stats/shared-types";
import type { HeroTalentFile } from "~/types/talents";
import { rolePageByRole } from "~/utils/publicRoles";
import { heroOgImage } from "~/utils/seo";

definePageMeta({ layout: "public" });

const route = useRoute();
const heroId = route.params.slug as string;
const { t, paths, locale, role: roleName, kda: formatKdaValue } = usePublicI18n();
const mode = usePublicMode();

const [{ data, error }, { data: listData }] = await Promise.all([
  usePublicApi<PublicHeroDetailResponse>(`/public/meta/heroes/${heroId}`, { query: () => ({ mode: mode.value }) }),
  usePublicApi<PublicHeroListResponse>("/public/meta/heroes"),
]);
if (error.value?.statusCode === 404) {
  throw createError({ statusCode: 404, statusMessage: t.value.errors.hero, fatal: true });
}
if (!data.value) {
  throw createError({ statusCode: 503, statusMessage: t.value.errors.unavailable, fatal: true });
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
const roleLabel = computed(() => roleName(hero.value.heroRole).toLowerCase());
const summary = computed(() =>
  played.value
    ? t.value.hero.summary(
        hero.value.heroName,
        roleLabel.value,
        formatPercent(hero.value.winrate),
        hero.value.gamesPlayed,
        formatPercent(hero.value.pickRate),
      )
    : t.value.hero.summaryEmpty(hero.value.heroName, patch),
);

useSiteSeo({
  title: () => t.value.hero.title(hero.value.heroName),
  description: () =>
    t.value.hero.description(
      hero.value.heroName,
      played.value ? t.value.hero.statsShort(formatPercent(hero.value.winrate), hero.value.gamesPlayed) : null,
      patch,
    ),
  path: () => paths.value.hero(heroId),
  image: heroOgImage(heroId),
});
</script>

<template>
  <article class="space-y-10">
    <header class="space-y-4">
      <MetaBreadcrumbs
        :items="[
          { name: t.crumbs.heroes, path: paths.heroes },
          { name: hero.heroName, path: paths.hero(heroId) },
        ]"
      />
      <div class="flex flex-wrap items-center gap-4">
        <HeroesHeroAvatar :hero-id="heroId" :name="hero.heroName" :role="hero.heroRole" :size="80" ring />
        <div>
          <p
            v-if="hero.heroRole"
            class="mb-1.5 inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide"
            :class="[roleColors.tint, roleColors.text]"
          >
            {{ roleName(hero.heroRole) }}
          </p>
          <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ t.hero.h1(hero.heroName) }}</h1>
        </div>
      </div>
      <p class="max-w-3xl text-muted">{{ summary }}</p>
      <MetaModeTabs />
    </header>

    <section v-if="played" aria-labelledby="stats-title">
      <h2 id="stats-title" class="sr-only">{{ t.hero.statsOf(hero.heroName) }}</h2>
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <UiStatTile
          :label="t.stat.winrate"
          :value="formatPercent(hero.winrate)"
          :tone="sampledWinrateTone(hero.winrate, hero.gamesPlayed)"
          :sublabel="reliable ? undefined : t.stat.smallSample"
        />
        <UiStatTile :label="t.stat.games" :value="String(hero.gamesPlayed)" />
        <UiStatTile :label="t.stat.popularity" :value="formatPercent(hero.pickRate)" :sublabel="t.stat.ofGames" />
        <UiStatTile :label="t.stat.kda" :value="formatKdaValue(kda)" :sublabel="`${formatAvg(hero.avgKills)} / ${formatAvg(hero.avgDeaths)} / ${formatAvg(hero.avgAssists)}`" />
        <UiStatTile :label="t.stat.kp" :value="formatPercent(hero.avgKillParticipation)" />
      </div>
    </section>

    <section v-if="popularBuild.length > 0" aria-labelledby="build-title" class="rounded-lg border border-border bg-surface p-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h2 id="build-title" class="font-heading text-lg font-medium">{{ t.hero.popularBuild }}</h2>
        <code v-if="popularBuildCode?.complete" class="rounded bg-background px-2 py-1 font-mono text-xs" :title="t.hero.pasteCode">
          {{ popularBuildCode.code }}
        </code>
      </div>
      <ol class="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <li v-for="pick in popularBuild" :key="pick.tier" class="flex items-center gap-2 text-sm">
          <span class="w-10 shrink-0 font-mono text-xs text-muted">{{ t.hero.level(pick.tier) }}</span>
          <UiTalentLabel :talent-name="pick.talentId" :hero-name="hero.heroName" :size="22" />
        </li>
      </ol>
    </section>

    <section aria-labelledby="talents-title">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 id="talents-title" class="font-heading text-xl font-medium">{{ t.hero.talentsOf(hero.heroName, patch) }}</h2>
        <TalentLanguageToggle v-if="locale === 'fr'" />
      </div>
      <div class="grid gap-4 md:grid-cols-2">
        <section v-for="tier in tiers" :key="tier" class="rounded-lg border border-border bg-surface p-4" :aria-label="t.hero.tierAria(tier)">
          <h3 class="mb-2 font-heading text-sm font-medium text-muted">{{ t.hero.tierTitle(tier) }}</h3>
          <p v-if="tierRows(tier).length === 0" class="text-sm text-muted">{{ t.hero.noData }}</p>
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
              <p v-if="row.talent" class="mt-1 text-xs leading-relaxed text-muted" v-html="row.talent.short[locale]" />
              <NuxtLink
                v-if="row.talent?.changedIn"
                :to="paths.patch(patchLabel(row.talent.changedIn))"
                class="mt-1 inline-block rounded bg-brand/15 px-1.5 py-px text-[11px] text-foreground/90 hover:underline"
              >
                {{ t.hero.changedIn(patchLabel(row.talent.changedIn)) }}
              </NuxtLink>
            </li>
          </ul>
        </section>
      </div>
    </section>

    <section v-if="played" aria-labelledby="matchups-title">
      <h2 id="matchups-title" class="mb-3 font-heading text-xl font-medium">{{ t.hero.matchupsOf(hero.heroName) }}</h2>
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <HeroesHeroMatchupList
          :title="t.hero.bestMatchups"
          tone="success"
          :entries="data!.matchups.bestMatchups"
          :link-for="(entry) => paths.versus(heroId, entry.heroId)"
          :empty-message="t.hero.noBest"
        />
        <HeroesHeroMatchupList
          :title="t.hero.worstMatchups"
          tone="danger"
          :entries="data!.matchups.worstMatchups"
          :link-for="(entry) => paths.versus(heroId, entry.heroId)"
          :empty-message="t.hero.noWorst"
        />
      </div>
    </section>

    <section v-if="data!.opponents.length > 0" aria-labelledby="opponents-title">
      <h2 id="opponents-title" class="font-heading text-xl font-medium">{{ t.hero.againstEach(hero.heroName) }}</h2>
      <p class="mt-1 text-sm text-muted">
        {{ t.hero.againstEachText(hero.heroName, formatPercent(data!.matchups.baselineWinrate), PUBLIC_META_MIN_GAMES) }}
      </p>
      <ul class="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="entry in data!.opponents" :key="entry.heroId">
          <NuxtLink
            :to="paths.versus(heroId, entry.heroId)"
            class="flex items-center gap-3 rounded-lg border border-border bg-surface p-2.5 text-sm hover:border-brand"
          >
            <HeroesHeroAvatar decorative :hero-id="entry.heroId" :name="entry.heroName" :role="entry.heroRole" :size="28" />
            <span class="min-w-0 flex-1 truncate">{{ t.hero.against(entry.heroName) }}</span>
            <span class="font-mono text-xs" :class="entry.deltaWinrate >= 0 ? 'text-success' : 'text-danger'">
              {{ formatSignedPercent(entry.deltaWinrate) }}
            </span>
            <span class="w-16 text-right font-mono text-xs text-muted">{{ t.hero.gamesShort(entry.gamesPlayed) }}</span>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section v-if="data!.maps.length > 0" aria-labelledby="maps-title">
      <h2 id="maps-title" class="mb-3 font-heading text-xl font-medium">{{ t.hero.byMap(hero.heroName) }}</h2>
      <ul class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="map in data!.maps" :key="map.mapId">
          <NuxtLink :to="paths.map(map.mapId)" class="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3 text-sm hover:border-brand">
            <span class="font-medium">{{ map.mapName }}</span>
            <span class="flex gap-3 font-mono text-xs">
              <span class="text-muted">{{ t.stat.gamesCount(map.gamesPlayed) }}</span>
              <span :class="TONE_TEXT_CLASS[sampledWinrateTone(map.winrate, map.gamesPlayed)]">{{ formatPercent(map.winrate) }}</span>
            </span>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section v-if="sameRole.length > 0" aria-labelledby="related-title">
      <div class="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="related-title" class="font-heading text-xl font-medium">{{ t.hero.others(roleLabel) }}</h2>
        <UiArrowLink v-if="rolePage" :to="paths.role(rolePage)">{{ t.layout.bestRole(rolePage.plural[locale]) }}</UiArrowLink>
      </div>
      <ul class="flex flex-wrap gap-2">
        <li v-for="other in sameRole" :key="other.heroId">
          <NuxtLink :to="paths.hero(other.heroId)" class="flex items-center gap-2 rounded-full border border-border bg-surface py-1 pl-1 pr-3 text-sm hover:border-brand">
            <HeroesHeroAvatar decorative :hero-id="other.heroId" :name="other.heroName" :role="other.heroRole" :size="24" />
            {{ other.heroName }}
          </NuxtLink>
        </li>
      </ul>
    </section>

    <MetaSignupCta :title="t.hero.ctaTitle(hero.heroName)" :text="t.hero.ctaText(hero.heroName)" />
  </article>
</template>
