<script setup lang="ts">
const tr = useT();
import type { PlayerAnnotationEntry, PlayerFriendshipStatus } from "@hots-stats/shared-types";
import type { PlayerListResponse } from "~/types/analytics";
import { PLAYERS_SORTABLE_COLUMNS, type PlayersSortableColumn } from "~/stores/usePlayersFiltersStore";
import { DEFAULT_GAME_MODE_TAG_KEYS, GAME_MODE_TAG_KEYS, type GameModeTagKey } from "~/utils/gameModeTags";
import type { UrlFilterSpec } from "~/utils/urlFilters";

definePageMeta({ middleware: "auth" });

useSeoMeta({
  title: "Joueurs",
  description:
    "Radar des joueurs croisés, alliés ou adversaires, dans tes parties Heroes of the Storm : victoires, défaites et rencontres.",
  ogTitle: "Joueurs - HotS Analytics",
  ogDescription:
    "Radar des joueurs croisés, alliés ou adversaires, dans tes parties Heroes of the Storm : victoires, défaites et rencontres.",
  ogImage: "/og/players-index.png",
  twitterCard: "summary_large_image",
  twitterImage: "/og/players-index.png",
  robots: "noindex, follow",
});

// Sort/filter keys the backend can sort by directly; every other sortable
// column (win-ratio, rating/notes/behavior, global winrate/K-D) is derived
// or annotation-sourced, so it's sorted client-side below instead.
const backendSortableColumns = ["battletag", "gamesTogether", "gamesAsAlly", "gamesAsOpponent", "wins", "losses"];

const filtersStore = usePlayersFiltersStore();
const { filters, sortKey, sortDir } = storeToRefs(filtersStore);
const gameModeStore = useGameModeStore();
const search = computed({
  get: () => filters.value.search,
  set: (value: string) => (filters.value.search = value),
});
function onSort(key: string) {
  filtersStore.onSort(key as PlayersSortableColumn);
}

const config = useRuntimeConfig();

const query = computed(() => ({
  sortBy: backendSortableColumns.includes(sortKey.value) ? sortKey.value : "gamesTogether",
  sortDir: sortDir.value,
  mode: gameModeStore.modeQueryParam,
}));

const { data, refresh } = await useApiFetch<PlayerListResponse>("/players", { query });

const sendingIds = reactive<Record<string, boolean>>({});

async function addFriend(accountUserId: string) {
  sendingIds[accountUserId] = true;
  try {
    await $fetch("/friends/requests", {
      method: "POST",
      baseURL: config.public.apiBase,
      credentials: "include",
      body: { userId: accountUserId },
    });
    await refresh();
  } finally {
    sendingIds[accountUserId] = false;
  }
}

function winRatio(wins: number, games: number): number | null {
  return games > 0 ? wins / games : null;
}

// Every player currently in the list needs its annotation fetched up front
// (not just the current page) so the Note/Commentaires/Comportement columns
// can be sorted correctly before pagination slices the list -- sorting only
// the visible page would silently reorder rows in and out of view as you
// page through.
const annotationsStore = usePlayerAnnotationsStore();
const allBattletags = computed(() => (data.value?.players ?? []).map((player) => player.battletag));
watch(allBattletags, (battletags) => {
  if (battletags.length > 0) annotationsStore.fetchMany(battletags);
}, { immediate: true });

const rows = computed(() => {
  const searchTerm = search.value.trim().toLowerCase();
  const filtered = (data.value?.players ?? [])
    .filter((player) => (searchTerm ? player.battletag.toLowerCase().includes(searchTerm) : true))
    .map((player) => {
      const annotation = annotationsStore.annotationFor(player.battletag);
      return {
        ...player,
        wins: player.winsAsAlly + player.winsAsOpponent,
        losses: player.gamesTogether - (player.winsAsAlly + player.winsAsOpponent),
        winRatioAsAlly: winRatio(player.winsAsAlly, player.gamesAsAlly),
        winRatioAsOpponent: winRatio(player.winsAsOpponent, player.gamesAsOpponent),
        ratingAverage: annotation?.ratingAverage ?? null,
        ratingCount: annotation?.ratingCount ?? 0,
        notesEntries: annotation?.entries ?? [],
        notesCount: annotation?.entries.length ?? 0,
        fdpCount: annotation?.fdpCount ?? 0,
        pgmCount: annotation?.pgmCount ?? 0,
        behaviorScore: (annotation?.pgmCount ?? 0) - (annotation?.fdpCount ?? 0),
      };
    });

  // Columns that aren't backend-sortable (annotation-derived, or global
  // stats computed alongside but not wired into the API's own `sortBy`) are
  // sorted client-side; every other column is already sorted server-side
  // via the `query` above.
  if (!backendSortableColumns.includes(sortKey.value)) {
    const key = sortKey.value as
      | "winRatioAsAlly"
      | "winRatioAsOpponent"
      | "ratingAverage"
      | "notesCount"
      | "behaviorScore"
      | "globalWinrate"
      | "globalKdRatio";
    const dir = sortDir.value === "asc" ? 1 : -1;
    return [...filtered].sort((a, b) => {
      const av = a[key];
      const bv = b[key];
      // Always push players with no data for that column (null) to the end,
      // regardless of sort direction, so they don't clutter the top when
      // sorting ascending.
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      return (av - bv) * dir;
    });
  }
  return filtered;
});

// Pagination slices `rows`, which is already filtered by `search` - the
// search box keeps matching across the whole list, not just the current page.
const { page, pageSize, total, paginated: pagedRows } = usePagination(rows, 20);

const accountsStore = useAccountsStore();

// URL <-> store projection (F2): copying the URL reproduces the filtered view.
const urlFilterSpecs: UrlFilterSpec[] = [
  { name: "q", kind: "string" },
  { name: "sort", kind: "enum", allowed: PLAYERS_SORTABLE_COLUMNS },
  { name: "dir", kind: "enum", allowed: ["asc", "desc"] },
  { name: "page", kind: "int" },
  { name: "mode", kind: "csv", allowed: GAME_MODE_TAG_KEYS },
  { name: "accounts", kind: "csv" },
];

useUrlFilterSync({
  specs: urlFilterSpecs,
  defaults: { q: "", sort: "gamesTogether", dir: "desc", page: 1, mode: [...DEFAULT_GAME_MODE_TAG_KEYS], accounts: [] },
  read: () => ({
    q: search.value,
    sort: sortKey.value,
    dir: sortDir.value,
    page: page.value,
    mode: gameModeStore.activeTags,
    accounts: accountsStore.selected ?? [],
  }),
  write: (values) => {
    if ("q" in values) search.value = values.q as string;
    if ("sort" in values) sortKey.value = values.sort as PlayersSortableColumn;
    if ("dir" in values) sortDir.value = values.dir as "asc" | "desc";
    if ("page" in values) page.value = values.page as number;
    if ("mode" in values) gameModeStore.setTags(values.mode as GameModeTagKey[]);
    if ("accounts" in values) accountsStore.setSelection(values.accounts as string[]);
  },
});

watch([() => gameModeStore.activeTags, search], () => {
  page.value = 1;
});

function rowClass(row: Record<string, unknown>): string {
  const annotation = annotationsStore.annotationFor(row.battletag as string);
  if (annotation?.fdpCount) return "bg-danger/5 hover:bg-danger/10";
  if (annotation?.pgmCount) return "bg-accent/5 hover:bg-accent/10";
  if (row.friendshipStatus === "friends") return "bg-success/5 hover:bg-success/10";
  return "";
}

const columns = [
  { key: "battletag", label: "Joueur", sortable: true },
  { key: "gamesTogether", label: "Rencontres", numeric: true, sortable: true },
  { key: "gamesAsAlly", label: tr("Allié"), numeric: true, sortable: true },
  { key: "gamesAsOpponent", label: "Adversaire", numeric: true, sortable: true },
  { key: "wins", label: "Victoires", numeric: true, sortable: true },
  { key: "losses", label: tr("Défaites"), numeric: true, sortable: true },
  { key: "winRatioAsAlly", label: tr("% victoires alliés"), numeric: true, sortable: true },
  { key: "winRatioAsOpponent", label: "% victoires adversaire", numeric: true, sortable: true },
  { key: "ratingAverage", label: "Note", numeric: true, sortable: true },
  { key: "notesCount", label: "Commentaires", numeric: true, sortable: true },
  { key: "behaviorScore", label: "Comportement", numeric: true, sortable: true },
  { key: "globalWinrate", label: "Ratio victoire", numeric: true, sortable: true },
  { key: "globalKdRatio", label: "Ratio K/D", numeric: true, sortable: true },
  { key: "account", label: "Compte" },
];

function goToPlayer(row: Record<string, unknown>) {
  navigateTo(`/players/${encodeURIComponent(row.battletag as string)}`);
}
</script>

<template>
  <div class="space-y-6">
    <h1 class="font-heading text-2xl font-semibold">{{ $tr(`Radar des joueurs`) }}</h1>
    <p class="text-sm text-muted">{{ $tr(`Tous les joueurs croisés (alliés ou adversaires) dans tes parties.`) }}</p>

    <UiSearchInput v-model="search" :placeholder="$tr(`Rechercher un joueur (Pseudo#12345)`)" />

    <UiFilterResetActions
      :filters-default="filtersStore.isFiltersDefault"
      :sort-default="filtersStore.isSortDefault"
      @reset-filters="filtersStore.resetFilters()"
      @reset-sort="filtersStore.resetSort()"
    />

    <UiTableScrollPanel>
    <UiDataTable
      :columns="columns"
      :rows="pagedRows"
      row-key="battletag"
      clickable
      :sort-key="sortKey"
      :sort-dir="sortDir"
      :row-class="rowClass"
      sticky-header
      @row-click="goToPlayer"
      @sort="onSort"
    >
      <template #cell-battletag="{ row }">
        <span class="font-mono underline-offset-2 hover:underline">{{ row.battletag }}</span>
      </template>
      <template #cell-ratingAverage="{ row }">
        <UiStarRatingAverage :average="row.ratingAverage as number | null" :count="row.ratingCount as number" size="h-3.5 w-3.5" />
      </template>
      <template #cell-notesCount="{ row }">
        <PlayersNotesButton :battletag="row.battletag as string" :entries="row.notesEntries as PlayerAnnotationEntry[]" />
      </template>
      <template #cell-behaviorScore="{ row }">
        <div class="flex items-center gap-1.5">
          <PlayersBehaviorBadges :fdp-count="row.fdpCount as number" :pgm-count="row.pgmCount as number" />
          <span v-if="(row.pgmCount as number) === 0 && (row.fdpCount as number) === 0" class="text-xs text-muted">-</span>
        </div>
      </template>
      <template #cell-globalWinrate="{ row }">
        <span :class="TONE_TEXT_CLASS[winrateTone(row.globalWinrate as number)]">
          {{ formatPercent(row.globalWinrate as number) }}
        </span>
        <span class="ml-1 text-xs text-muted">({{ row.globalGamesPlayed }})</span>
      </template>
      <template #cell-globalKdRatio="{ row }">
        {{ row.globalKdRatio === null ? "Parfait" : (row.globalKdRatio as number).toFixed(2) }}
      </template>
      <template #cell-wins="{ row }">
        <span class="inline-flex items-center justify-center rounded-md bg-success/10 px-2 py-0.5 font-mono text-success">
          {{ row.wins }}
        </span>
      </template>
      <template #cell-losses="{ row }">
        <span class="inline-flex items-center justify-center rounded-md bg-danger/10 px-2 py-0.5 font-mono text-danger">
          {{ row.losses }}
        </span>
      </template>
      <template #cell-winRatioAsAlly="{ row }">
        <span
          v-if="row.winRatioAsAlly !== null"
          :title="$tr(`Victoires dans les parties où ce joueur était dans ton équipe ({gamesAsAlly} parties)`, { gamesAsAlly: String(row.gamesAsAlly) })"
        >
          {{ Math.round((row.winRatioAsAlly as number) * 100) }}%
        </span>
        <span v-else class="text-muted">-</span>
      </template>
      <template #cell-winRatioAsOpponent="{ row }">
        <span
          v-if="row.winRatioAsOpponent !== null"
          :title="$tr(`Victoires dans les parties où ce joueur était dans l'équipe adverse ({gamesAsOpponent} parties)`, { gamesAsOpponent: String(row.gamesAsOpponent) })"
        >
          {{ Math.round((row.winRatioAsOpponent as number) * 100) }}%
        </span>
        <span v-else class="text-muted">-</span>
      </template>
      <template #cell-account="{ row }">
        <PlayersFriendshipBadge
          :status="row.friendshipStatus as PlayerFriendshipStatus"
          variant="inline"
          :friends-to="`/friends/${row.accountUserId}`"
          :can-add="Boolean(row.accountUserId)"
          :add-loading="sendingIds[row.accountUserId as string]"
          @add="addFriend(row.accountUserId as string)"
        />
      </template>
    </UiDataTable>
    </UiTableScrollPanel>

    <div v-if="total > pageSize" class="flex justify-center">
      <UPagination v-model:page="page" :items-per-page="pageSize" :total="total" />
    </div>
  </div>
</template>
