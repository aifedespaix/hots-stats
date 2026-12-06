<script setup lang="ts">
const tr = useT();
import type { MatchDetailResponse } from "~/types/matches";
import type { ScoreboardRow } from "~/types/coach";
import type { MatchSlotHero } from "~/types/spatial";
import {
  timelineEventStep,
  timelineEventsAround,
  timelineFocusAt,
  timelineStateAt,
  type MatchTimelineInput,
} from "~/composables/useMatchTimelineSeries";
import type { TimelineWindow } from "~/composables/useTimelineViewport";

definePageMeta({ middleware: "auth" });

const route = useRoute();

// This endpoint returns one specific match by id and ignores `mode`
// entirely server-side, so it must opt out of useApiFetch's default game-mode
// query injection. Leaving it on made the fetch's auto-generated key reactive
// to the persisted (localStorage-only) game-mode filter: whenever that
// filter differs from the SSR default the moment it's restored client-side,
// Nuxt treats it as a different request, discards the SSR-fetched payload,
// and refetches from scratch right after hydration -- on a hard reload that
// briefly (or, combined with this app's hydration-patch issues, sometimes
// permanently) shows the "Partie introuvable" error state before the refetch
// resolves.
const { data, error } = await useApiFetch<MatchDetailResponse>(`/matches/${route.params.id}`, {
  withGameMode: false,
});
const { data: authData } = useAuthUser();

const matchTitle = computed(() => data.value?.match.mapName ?? "Game Coach");
const matchSeoDescription = computed(() =>
  data.value
    ? `Scoreboard enrichi et analyse Coach de la partie sur ${data.value.match.mapName} : KDA, participation aux kills, talents et diagnostics de combat.`
    : tr("Scoreboard enrichi et analyse Coach d'une partie Heroes of the Storm."),
);

// Scoped to this page only (unhead tears it down on unmount): lets the
// heatmaps tab's shell "magnetize" scrolling toward it (`snap-start` below)
// instead of the page settling wherever a scroll gesture happens to stop.
useHead({ htmlAttrs: { class: "snap-y snap-proximity" } });

useSeoMeta({
  title: () => matchTitle.value,
  description: () => matchSeoDescription.value,
  ogTitle: () => `${matchTitle.value} - HotS Analytics`,
  ogDescription: () => matchSeoDescription.value,
  ogImage: "/og/matches-[id].png",
  twitterCard: "summary_large_image",
  twitterImage: "/og/matches-[id].png",
  robots: "noindex, follow",
});

// Every account the viewer owns -- a merged view means "me" is a set, not a
// single BattleTag (see utils/myAccounts.ts).
const myBattletags = computed(() =>
  myBattletagSet(authData.value?.user?.accounts, authData.value?.user?.battletag ?? null),
);
const allPlayers = computed(() => data.value?.teams.flatMap((team) => team.players) ?? []);

/** Every participant as (BattleTag, team, hero) -- one shape for both the chronology
 * input and the heatmap recap's kill crediting. */
const matchPlayers = computed(() =>
  allPlayers.value.map((player) => ({ battletag: player.battletag, team: player.team, heroName: player.heroName })),
);

const annotationsStore = usePlayerAnnotationsStore();
watch(
  allPlayers,
  (players) => {
    if (players.length > 0) annotationsStore.fetchMany(players.map((player) => player.battletag));
  },
  { immediate: true },
);

const tabItems = [
  { label: "Statistiques & Scoreboard", icon: "i-heroicons-table-cells", slot: "scoreboard" as const },
  { label: "Heatmaps & Placement", icon: "i-heroicons-viewfinder-circle", slot: "heatmaps" as const },
  { label: "Chronologie", icon: "i-heroicons-clock", slot: "chronology" as const },
];

// --- Tab 1: enriched scoreboard -------------------------------------------

const scoreboardRows = computed(() => buildScoreboardRows(allPlayers.value, myBattletags.value));
const performerBadges = computed(() => topPerformerBadges(scoreboardRows.value));
const viewerAllyRows = computed(() => scoreboardRows.value.filter((r) => r.isAlly));
const viewerEnemyRows = computed(() => scoreboardRows.value.filter((r) => !r.isAlly));

/** Null when the viewer isn't a participant in this match (e.g. viewing a
 * teammate's upload third-hand) -- shown next to the title, above the tabs,
 * so it reads the same on every tab (recap/heatmap/chronology). */
const viewerWon = computed<boolean | null>(() => scoreboardRows.value.find((r) => r.isMe)?.winner ?? null);

// --- Tab 3: chronology -----------------------------------------------------

const timelineInput = computed<MatchTimelineInput>(() => ({
  timeline: data.value?.timeline ?? null,
  players: matchPlayers.value,
  durationSeconds: data.value?.match.durationSeconds ?? 0,
  myBattletags: [...myBattletags.value],
}));

const {
  series: timelineSeries,
  scrubSeconds: timelineScrubSeconds,
  durationSeconds: timelineDuration,
} = useMatchTimelineSeries(timelineInput);

/** "Moi" by default -- my lane full height, the other nine as context. "Les 10
 * joueurs" gives everyone an equal, named lane. */
const laneMode = ref<"me" | "all">("me");

const {
  window: timelineWindow,
  isZoomed: timelineIsZoomed,
  zoomTo: zoomTimelineTo,
  zoomAround: zoomTimelineAround,
  panBy: panTimeline,
  reset: resetTimelineZoom,
} = useTimelineViewport(timelineDuration);

const {
  playing: timelinePlaying,
  speed: timelineSpeed,
  toggle: toggleTimelinePlay,
  cycleSpeed: cycleTimelineSpeed,
  stop: stopTimelinePlayback,
} = useTimelinePlayback({ positionSeconds: timelineScrubSeconds, durationSeconds: timelineDuration });

/** Everything the detail panel reads, derived from the one shared cursor. */
const timelineState = computed(() => timelineStateAt(timelineSeries.value, timelineScrubSeconds.value));
const timelineFocus = computed(() => timelineFocusAt(timelineSeries.value, timelineScrubSeconds.value));
const timelineAround = computed(() =>
  timelineEventsAround(timelineSeries.value.events, timelineScrubSeconds.value),
);

function stepTimelineEvent(direction: -1 | 1) {
  const event = timelineEventStep(timelineSeries.value.events, timelineScrubSeconds.value, direction);
  if (event) timelineScrubSeconds.value = event.atSeconds;
}

function seekTimeline(atSeconds: number) {
  timelineScrubSeconds.value = atSeconds;
}

function onTimelineZoomWindow(window: TimelineWindow) {
  zoomTimelineTo(window.startSeconds, window.endSeconds);
}

function onTimelineZoomAround(payload: { anchorSeconds: number; factor: number }) {
  zoomTimelineAround(payload.anchorSeconds, payload.factor);
}

/** The chronology tab is built to fit one screen: the chart flexes into the
 * height that is left instead of pushing the page down. Its own top offset is
 * therefore measured rather than hard-coded -- the layout's sticky header, the
 * page title and the tab list all sit above it, and their heights are not ours
 * to assume. The fallback keeps SSR and the first paint sane. */
const chronologyShell = ref<HTMLElement | null>(null);
const { offset: chronologyOffset, measure: measureChronologyOffset } = useViewportOffset(chronologyShell);

/** Same idea for the heatmaps tab: pinned to `100dvh - offset` so the map and
 * its controls fit in one screen on common viewports; `overflow-y-auto` is
 * the fallback for a comparison-mode layout or a tall map that doesn't. */
const heatmapsShell = ref<HTMLElement | null>(null);
const { offset: heatmapsOffset, measure: measureHeatmapsOffset } = useViewportOffset(heatmapsShell);

function onTabChange() {
  stopTimelinePlayback();
  nextTick(measureChronologyOffset);
  nextTick(measureHeatmapsOffset);
}

// The tab body only mounts once its tab is active, and the match data arrives
// asynchronously (which can reflow the title above it).
watch([chronologyShell, data], () => nextTick(measureChronologyOffset));
watch([heatmapsShell, data], () => nextTick(measureHeatmapsOffset));

/** The team the viewer played on, so the chronology says "mon équipe" rather
 * than "équipe 0"; null when the viewer isn't in this match. */
const viewerTeam = computed<0 | 1 | null>(() => {
  const mine = scoreboardRows.value.find((row) => row.isMe);
  return mine ? (mine.team === 0 ? 0 : 1) : null;
});

// --- Tab 2: spatial analysis ------------------------------------------------

const spatialGrid = computed(() => data.value?.spatial?.grid ?? null);
const spatialMatchHeroes = computed<MatchSlotHero[]>(() => {
  const spatial = data.value?.spatial;
  if (!spatial) return [];
  const rowById = new Map(scoreboardRows.value.map((row) => [row.id, row]));
  return spatial.heroes.flatMap((hero) => {
    const row = rowById.get(hero.matchPlayerId);
    if (!row) return [];
    return [
      {
        matchPlayerId: hero.matchPlayerId,
        battletag: row.battletag,
        heroId: row.heroId,
        heroName: row.heroName,
        team: row.team,
        isAlly: row.isAlly,
        layers: hero.layers,
      },
    ];
  });
});

/** Hero options for Slot B's "Historique" picker in the 2-Slot comparison --
 * scoped to this match's own 10 heroes (not the full roster) since the most
 * natural comparison here is "this game's Muradin vs my historical
 * Muradin", not an arbitrary hero never played this game. */
const spatialHeroOptions = computed(() => spatialMatchHeroes.value.map((h) => ({ id: h.heroId, name: h.heroName })));

/** Default sort: me, then my teammates, then opponents. */
function rank(row: ScoreboardRow): number {
  if (row.isMe) return 0;
  return row.isAlly ? 1 : 2;
}

type SortableColumn =
  | "battletag"
  | "heroName"
  | "kills"
  | "deaths"
  | "assists"
  | "killParticipation"
  | "damagePerDeath"
  | "heroDamage"
  | "siegeDamage"
  | "healing"
  | "xpShare"
  | "damageTaken";

const { sortKey, sortDir, onSort } = useSortState<SortableColumn | "default">("default", "desc");

const sortedRows = computed(() => {
  const rows = [...scoreboardRows.value];
  const key = sortKey.value;
  if (key === "default") return rows.sort((a, b) => rank(a) - rank(b));
  return sortByKey(rows, key, sortDir.value);
});

// --- Coach insights modal, opened by clicking a hero row in the scoreboard ---

const selectedBattletag = ref<string | null>(null);
const coachModalOpen = ref(false);

function openCoachModal(battletag: string) {
  selectedBattletag.value = battletag;
  coachModalOpen.value = true;
}

const selectedRow = computed(() => scoreboardRows.value.find((r) => r.battletag === selectedBattletag.value) ?? null);
const subjectTeamRows = computed(() =>
  selectedRow.value ? scoreboardRows.value.filter((r) => r.team === selectedRow.value!.team) : [],
);
const subjectEnemyRows = computed(() =>
  selectedRow.value ? scoreboardRows.value.filter((r) => r.team !== selectedRow.value!.team) : [],
);

const coachInsights = computed(() => {
  if (!selectedRow.value) return [];
  return buildCoachInsights({
    me: selectedRow.value,
    myTeam: subjectTeamRows.value,
    enemyTeam: subjectEnemyRows.value,
    timeline: data.value?.timeline ?? null,
    tr,
  });
});

// Ready verdicts first: a match ingested before the daemon started sending
// `timeline` data has every timeline-dependent pillar as "unavailable" (see
// coachAnalysis.ts), so leading with what's actually actionable avoids
// burying the ready insights at the bottom of the grid.
const displayedInsights = computed(() =>
  [...coachInsights.value].sort((a, b) => Number(a.status !== "ready") - Number(b.status !== "ready")),
);
</script>

<template>
  <UiErrorState v-if="error" :status-code="404" :message="$tr(`Partie introuvable.`)" back-to="/matches" back-label="Retour à l'historique" />

  <div v-else-if="data" class="space-y-6">
    <div>
      <UiBackLink to="/matches" :label="$tr(`Retour à l'historique`)" />
      <div class="mt-2 flex flex-wrap items-center gap-3">
        <h1 class="font-heading text-2xl font-semibold">{{ data.match.mapName }}</h1>
        <span
          v-if="viewerWon !== null"
          class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold"
          :class="viewerWon ? 'border-success/30 bg-success/10 text-success' : 'border-danger/30 bg-danger/10 text-danger'"
        >
          <span aria-hidden="true">{{ outcomeGlyph(viewerWon) }}</span>
          {{ viewerWon ? $tr(`Victoire`) : $tr(`Défaite`) }}
        </span>
      </div>
      <p class="mt-1 text-sm text-muted">
        {{ $tr(formatGameMode(data.match.gameMode)) }} · {{ formatDate(data.match.playedAt) }} ·
        {{ formatDuration(data.match.durationSeconds) }}<template v-if="formatRegion(data.match.region)"> · {{ $tr(formatRegion(data.match.region)) }}</template>
      </p>
    </div>

    <UAlert
      v-if="!data.statsReliable"
      color="warning"
      variant="subtle"
      icon="i-heroicons-exclamation-triangle"
      :title="$tr(`Statistiques potentiellement incorrectes`)"
      :description="$tr(`Cette partie a été analysée par une ancienne version du parseur, qui pouvait mal attribuer certaines stats de combat (dégâts, soins, XP figés à 0 ou dupliqués entre joueurs). Elle sera corrigée automatiquement à la prochaine synchronisation du daemon du joueur qui l'a envoyée, si le fichier de replay est encore présent sur son disque.`)"
    />

    <UTabs :items="tabItems" variant="pill" class="w-full" @update:model-value="onTabChange">
      <template #scoreboard>
        <div class="mt-4 space-y-6">
          <CoachTeamTotalsBar :my-team="viewerAllyRows" :enemy-team="viewerEnemyRows" />

          <CoachScoreboardTable
            :rows="sortedRows"
            :badges="performerBadges"
            :sort-key="sortKey"
            :sort-dir="sortDir"
            @sort="onSort"
            @select-player="openCoachModal"
          />

          <CoachPlayerTalents :players="sortedRows" :game-version="data?.match.gameVersion ?? null" />
        </div>
      </template>

      <template #heatmaps>
        <div
          ref="heatmapsShell"
          class="mt-4 snap-start scroll-mt-[65px] lg:h-[calc(100dvh-var(--heatmaps-offset))] lg:overflow-y-auto"
          :style="{ '--heatmaps-offset': (heatmapsOffset ?? 304) + 'px' }"
        >
          <SpatialSlotGroup
            v-if="spatialGrid && spatialMatchHeroes.length > 0"
            :map-id="data.match.mapId"
            :grid-cols="spatialGrid.cols"
            :grid-rows="spatialGrid.rows"
            :match-heroes="spatialMatchHeroes"
            :match-deaths="data.timeline?.deaths ?? []"
            :highlight-at-seconds="timelineScrubSeconds"
            :hero-options="spatialHeroOptions"
            :my-battletag="authData?.user?.battletag ?? null"
            :my-battletags="[...myBattletags]"
            :level-snapshots="data.timeline?.levelSnapshots ?? []"
            :structure-events="data.timeline?.structureEvents ?? []"
            :trajectories="data.spatial?.trajectories ?? []"
            :duration-seconds="data.match.durationSeconds"
            :viewer-team="viewerTeam"
            :players="matchPlayers"
          />
          <CoachHeatmapsPlaceholder v-else :calibrated="data.spatialCalibrated" />
        </div>
      </template>

      <template #chronology>
        <div
          ref="chronologyShell"
          class="mt-4 flex flex-col gap-3 lg:h-[calc(100dvh-var(--chronology-offset))] lg:min-h-0"
          :style="{ '--chronology-offset': (chronologyOffset ?? 304) + 'px' }"
        >
          <ChartsMatchTimelineControls
            :lane-mode="laneMode"
            :playing="timelinePlaying"
            :speed="timelineSpeed"
            :is-zoomed="timelineIsZoomed"
            :scrub-seconds="timelineScrubSeconds"
            :duration-seconds="timelineDuration"
            :has-events="timelineSeries.events.length > 0"
            @update:lane-mode="laneMode = $event"
            @toggle-play="toggleTimelinePlay"
            @cycle-speed="cycleTimelineSpeed"
            @step="stepTimelineEvent"
            @reset-zoom="resetTimelineZoom"
            @update:scrub-seconds="timelineScrubSeconds = $event"
          />

          <div class="grid gap-4 lg:min-h-0 lg:flex-1 lg:grid-cols-[minmax(0,1fr)_21rem]">
            <div class="flex min-w-0 flex-col lg:min-h-0">
              <ChartsMatchTimelineChart
                class="lg:min-h-0 lg:flex-1"
                :series="timelineSeries"
                :duration-seconds="timelineDuration"
                :window="timelineWindow"
                :scrub-seconds="timelineScrubSeconds"
                :ally-team="viewerTeam"
                :lane-mode="laneMode"
                :focus="timelineFocus"
                :is-zoomed="timelineIsZoomed"
                @scrub="timelineScrubSeconds = $event"
                @zoom-window="onTimelineZoomWindow"
                @zoom-around="onTimelineZoomAround"
                @pan="panTimeline"
                @reset-zoom="resetTimelineZoom"
              />
            </div>

            <ChartsMatchTimelineDetail
              class="lg:min-h-0"
              :series="timelineSeries"
              :seconds="timelineScrubSeconds"
              :state="timelineState"
              :around="timelineAround"
              :focus="timelineFocus"
              :ally-team="viewerTeam"
              @seek="seekTimeline"
            />
          </div>
        </div>

        <!-- Deliberately a sibling of the shell, not a child: the shell's height
        is pinned to the viewport (`lg:h-[calc(100dvh-...)]`), so an objectives
        list inside it wins the vertical space the chart's `flex-1` lane needs.
        On a camp-heavy map (Le val maudit: 22 objectives) that starved the chart
        to 0px -- the graph vanished and the list overflowed the panel. Below the
        shell the list simply flows and the page scrolls. -->
        <ChartsMatchObjectives
          :objectives="timelineSeries.objectives"
          :duration-seconds="timelineDuration"
          :ally-team="viewerTeam"
        />
      </template>
    </UTabs>

    <CoachInsightsModal
      v-model="coachModalOpen"
      :players="scoreboardRows"
      :selected-battletag="selectedBattletag"
      :insights="displayedInsights"
      @update:selected-battletag="selectedBattletag = $event"
    />
  </div>
</template>
