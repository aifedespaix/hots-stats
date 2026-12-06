<script setup lang="ts">
const tr = useT();
import {
  DRAFT_MIN_RANKED_GAMES_FOR_RANKING,
  type DriversResponse,
  type PatternsResponse,
} from "@hots-stats/shared-types";
import type { WeaknessesResponse } from "~/types/weaknesses";
import { rankedModeQuery } from "~/composables/useProgression";
import type { WeaknessTrend } from "~/utils/weaknesses";

definePageMeta({ middleware: "auth" });

useSeoMeta({
  title: "Diagnostic",
  description:
    "Tes patterns de combat récurrents, ce qui sépare tes victoires de tes défaites, tes matchups défavorables et tes talents sous-performants sur tes parties classées.",
  ogTitle: "Diagnostic - HotS Analytics",
  ogDescription:
    "Tes patterns de combat récurrents, ce qui sépare tes victoires de tes défaites, tes matchups défavorables et tes talents sous-performants sur tes parties classées.",
  ogImage: "/og/analysis-index.png",
  twitterCard: "summary_large_image",
  twitterImage: "/og/analysis-index.png",
  robots: "noindex, follow",
});

interface TrendPoint {
  playedAt: string;
  winner: boolean;
}

// How many of the most recent ranked games count as "recent form", vs the
// all-time ranked win rate as the baseline -- same idea as the trend chart
// on /matches, just condensed into a single before/after comparison.
const RECENT_TREND_WINDOW = 20;

const { data: weaknesses } = await useApiFetch<WeaknessesResponse>("/weaknesses");
const { data: trendData } = await useApiFetch<{ points: TrendPoint[] }>("/matches/trend", {
  query: rankedModeQuery(),
});

// B3: fold A1 (patterns) and A4 (drivers) into the Diagnostic. Both are
// personal-only endpoints, fetched with the same ranked override as the trend
// above -- the page never follows the global game-mode header filter. Neither is
// awaited, so the base /weaknesses + /matches/trend load is unchanged; the two
// panels render their own loading state.
const { data: patterns, pending: patternsPending, error: patternsError } = useApiFetch<PatternsResponse>(
  "/stats/patterns",
  { query: rankedModeQuery() },
);
const { data: drivers, pending: driversPending, error: driversError } = useApiFetch<DriversResponse>(
  "/stats/drivers",
  { query: rankedModeQuery() },
);

const trend = computed<WeaknessTrend | undefined>(() => {
  const points = trendData.value?.points ?? [];
  if (points.length === 0) return undefined;

  const recent = points.slice(-RECENT_TREND_WINDOW);
  const wins = points.filter((p) => p.winner).length;
  const recentWins = recent.filter((p) => p.winner).length;

  return {
    allTimeWinrate: wins / points.length,
    recentWinrate: recentWins / recent.length,
    recentGames: recent.length,
  };
});

const totalRankedGames = computed(() => (weaknesses.value?.maps ?? []).reduce((sum, m) => sum + m.gamesPlayed, 0));

const topLeaks = computed(() => (weaknesses.value ? getTopWeaknesses(weaknesses.value, { trend: trend.value, tr }) : []));
const topStrengths = computed(() =>
  weaknesses.value ? getTopStrengths(weaknesses.value, { trend: trend.value, tr }) : [],
);

// --- Matchups: searchable + sortable, worst winrate first by default ---
type MatchupSortKey = "heroName" | "gamesPlayed" | "winrate";
const matchupsSearch = ref("");
// Most-played first: sorting by ascending winrate put 1-game 0% matchups on top,
// i.e. pure noise ahead of the matchups that actually say something.
const {
  sortKey: matchupsSortKey,
  sortDir: matchupsSortDir,
  onSort: onMatchupsSort,
} = useSortState<MatchupSortKey>("gamesPlayed", "desc");

const filteredMatchups = computed(() => {
  const term = matchupsSearch.value.trim().toLowerCase();
  const rows = (weaknesses.value?.matchups ?? []).filter((m) =>
    term ? gameNameMatches(m.heroName, term) : true,
  );
  return sortByKey(rows, matchupsSortKey.value, matchupsSortDir.value);
});

const matchupColumns = [
  { key: "heroName", label: tr("Héros adverse"), sortable: true },
  { key: "gamesPlayed", label: tr("Parties"), numeric: true, sortable: true },
  { key: "winrate", label: "Winrate", numeric: true, sortable: true },
];

// --- Talents sous-performants: searchable + sortable, API order (worst habit first) by default ---
type TalentSortKey = "default" | "heroName" | "tier" | "talentName" | "talentWinrate" | "heroWinrate";
const talentsSearch = ref("");
const {
  sortKey: talentsSortKey,
  sortDir: talentsSortDir,
  onSort: onTalentsSort,
} = useSortState<TalentSortKey>("default", "desc");

const filteredTalents = computed(() => {
  const term = talentsSearch.value.trim().toLowerCase();
  const rows = (weaknesses.value?.talents ?? []).filter((t) => {
    if (!term) return true;
    return (
      gameNameMatches(t.heroName, term) ||
      formatTalentName(t.talentName, t.heroName, "fr").toLowerCase().includes(term) ||
      formatTalentName(t.talentName, t.heroName, "en").toLowerCase().includes(term)
    );
  });
  const key = talentsSortKey.value;
  return key === "default" ? rows : sortByKey(rows, key, talentsSortDir.value);
});

const talentColumns = [
  { key: "heroName", label: tr("Héros"), sortable: true },
  { key: "tier", label: "Palier", numeric: true, sortable: true },
  { key: "talentName", label: "Talent", sortable: true },
  { key: "talentWinrate", label: tr("Ta winrate"), numeric: true, sortable: true },
  { key: "heroWinrate", label: tr("Moyenne héros"), numeric: true, sortable: true },
];
</script>

<template>
  <div class="flex flex-col gap-4">
    <div>
      <h1 class="font-heading text-2xl font-semibold">{{ $tr(`Diagnostic`) }}</h1>
      <p class="mt-1 text-sm text-muted">
        {{ $tr(`Basé uniquement sur tes parties classées (`) }}{{ totalRankedGames }} {{ $tr(`au total) -- au moins`) }}
        {{ DRAFT_MIN_RANKED_GAMES_FOR_RANKING }} {{ $tr(`parties sont nécessaires avant qu'une carte ou un matchup soit retenu comme point faible ou fort.`) }}
        <span class="block">{{ $tr(`Le filtre de modes de l'en-tête ne s'applique pas à cette page.`) }}</span>
      </p>
    </div>

    <!-- B3: recurring combat patterns (A1) and win/loss drivers (A4), ranked-only
    like the rest of the page. Kept above the leaks/strengths synthesis so the
    Diagnostic reads as the full picture. -->
    <ProgressPatternTable
      :aggregate="patterns?.aggregate ?? null"
      :loading="patternsPending"
      :error="Boolean(patternsError)"
    />

    <ProgressDriverList
      :drivers="drivers?.drivers ?? []"
      :matches="drivers?.matches ?? 0"
      :loading="driversPending"
      :error="Boolean(driversError)"
    />

    <!-- Points faibles / points forts: kept compact and side by side on wide screens so the
    synthesis doesn't push the browsable tables below the fold. -->
    <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <div v-if="topLeaks.length > 0" class="rounded-lg border border-danger/30 bg-danger/5 p-3 sm:p-4">
        <h2 class="mb-2 flex items-center gap-1.5 font-heading text-sm font-semibold">
          <UIcon name="i-heroicons-exclamation-triangle" class="h-4 w-4 text-danger" />
          {{ $tr(`Points faibles`) }}
        </h2>
        <ol class="space-y-2">
          <li v-for="(leak, index) in topLeaks" :key="leak.key" class="flex items-start gap-2">
            <span
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-danger/15 text-[11px] font-semibold text-danger"
            >
              {{ index + 1 }}
            </span>
            <div class="min-w-0">
              <p class="text-sm font-medium leading-tight">{{ leak.label }}</p>
              <p class="text-xs leading-tight text-muted">{{ leak.detail }}</p>
            </div>
          </li>
        </ol>
      </div>
      <UiStateCard
        v-else
        state="empty"
        size="sm"
        :message="
          totalRankedGames === 0
            ? $tr(`Pas encore de parties classées enregistrées -- reviens ici après quelques games.`)
            : $tr(`Aucun point faible marquant sur tes {totalRankedGames} parties classées.`, { totalRankedGames })
        "
      />

      <div v-if="topStrengths.length > 0" class="rounded-lg border border-success/30 bg-success/5 p-3 sm:p-4">
        <h2 class="mb-2 flex items-center gap-1.5 font-heading text-sm font-semibold">
          <UIcon name="i-heroicons-trophy" class="h-4 w-4 text-success" />
          {{ $tr(`Points forts`) }}
        </h2>
        <ol class="space-y-2">
          <li v-for="(strength, index) in topStrengths" :key="strength.key" class="flex items-start gap-2">
            <span
              class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-success/15 text-[11px] font-semibold text-success"
            >
              {{ index + 1 }}
            </span>
            <div class="min-w-0">
              <p class="text-sm font-medium leading-tight">{{ strength.label }}</p>
              <p class="text-xs leading-tight text-muted">{{ strength.detail }}</p>
            </div>
          </li>
        </ol>
      </div>
      <UiStateCard
        v-else
        state="empty"
        size="sm"
        :message="
          totalRankedGames === 0
            ? $tr(`Pas encore de parties classées enregistrées -- reviens ici après quelques games.`)
            : $tr(`Aucun point fort marquant sur tes {totalRankedGames} parties classées.`, { totalRankedGames })
        "
      />
    </div>

    <!-- Browsable table: never collapsed, panel scrolls its own content (header pinned)
    from lg up so it doesn't stretch the whole page. -->
    <!-- Desktop: 50/50 side-by-side grid. Mobile: stacked, each panel scrolling on its own. -->
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <UiPanel
        v-model:search="matchupsSearch"
        :title="$tr(`Matchups`)"
        :count="filteredMatchups.length"
        :search-placeholder="$tr(`Rechercher un héros`)"
      >
        <UiDataTable
          :columns="matchupColumns"
          :rows="filteredMatchups"
          row-key="heroId"
          sticky-header
          :sort-key="matchupsSortKey"
          :sort-dir="matchupsSortDir"
          @sort="onMatchupsSort"
        >
          <template #cell-winrate="{ row }">
            <span :class="TONE_TEXT_CLASS[sampledWinrateTone(row.winrate as number, row.gamesPlayed as number)]">
              {{ formatPercent(row.winrate as number) }}
            </span>
          </template>
        </UiDataTable>
      </UiPanel>

      <UiPanel
        v-model:search="talentsSearch"
        :title="$tr(`Talents sous-performants`)"
        :count="filteredTalents.length"
        :search-placeholder="$tr(`Héros ou talent`)"
      >
        <UiDataTable
          :columns="talentColumns"
          :rows="filteredTalents"
          row-key="talentId"
          mobile-primary-key="talentName"
          mobile-secondary-key="heroName"
          sticky-header
          :sort-key="talentsSortKey"
          :sort-dir="talentsSortDir"
          @sort="onTalentsSort"
        >
          <template #cell-talentName="{ row }">
            <UiTalentLabel :talent-name="row.talentName as string" :hero-name="row.heroName as string" :size="20" />
          </template>
          <template #cell-talentWinrate="{ row }">
            <span class="text-danger">{{ formatPercent(row.talentWinrate as number) }}</span>
          </template>
          <template #cell-heroWinrate="{ row }">{{ formatPercent(row.heroWinrate as number) }}</template>
        </UiDataTable>
      </UiPanel>
    </div>
  </div>
</template>
