<script setup lang="ts">
const tr = useT();
import { useClipboard } from "@vueuse/core";
import { MATCH_EXPORT_MAX_ROWS, UNKNOWN_GAME_VERSION } from "@hots-stats/shared-types";
import type { MatchListResponse } from "~/types/matches";
import { MATCHES_SORTABLE_COLUMNS, type MatchesSortableColumn } from "~/stores/useMatchesFiltersStore";
import { DEFAULT_GAME_MODE_TAG_KEYS, GAME_MODE_TAG_KEYS, type GameModeTagKey } from "~/utils/gameModeTags";
import type { UrlFilterSpec } from "~/utils/urlFilters";
import { matchCommandEntries } from "~/utils/commandPalette";

definePageMeta({ middleware: "auth" });

useSeoMeta({
  title: "Historique",
  description:
    "Historique complet de tes parties Heroes of the Storm avec filtres par mode, héros, carte et joueur croisé.",
  ogTitle: "Historique - HotS Analytics",
  ogDescription:
    "Historique complet de tes parties Heroes of the Storm avec filtres par mode, héros, carte et joueur croisé.",
  ogImage: "/og/matches-index.png",
  twitterCard: "summary_large_image",
  twitterImage: "/og/matches-index.png",
  robots: "noindex, follow",
});

interface FiltersResponse {
  heroes: { id: string; name: string }[];
  maps: { id: string; name: string }[];
  gameVersions: string[];
}

interface PlayerSearchResponse {
  players: string[];
  hasMore: boolean;
}

const config = useRuntimeConfig();
const { locale } = useAppLocale();
const { data: filterOptions } = await useApiFetch<FiltersResponse>("/matches/filters");

// Visiting the page is what clears the "new games" nav chip -- the sync
// toast watermark (which games we've *notified* about) is tracked
// separately. `engagement.matchesTotal` can still be its stale startup
// default (0) at this point, since the background poll it's normally fed
// by (see useEngagementWatchers) hasn't necessarily resolved yet -- marking
// visited against that stale value would peg the badge's baseline at 0 and
// make it falsely count the whole history as "new" once the poll catches
// up. Fetch the same lightweight total the poll uses so the baseline is
// always current when we clear it.
{
  const engagementStore = useEngagementStore();
  const { data: freshMatchesTotal } = await useApiFetch<MatchListResponse>("/matches", {
    query: { page: 1, pageSize: 1, sortBy: "playedAt", sortDir: "desc" },
  });
  if (freshMatchesTotal.value) engagementStore.reportMatchesTotal(freshMatchesTotal.value.total);
  engagementStore.markMatchesVisited();
}

const filtersStore = useMatchesFiltersStore();
const { filters, sortKey, sortDir } = storeToRefs(filtersStore);
const gameModeStore = useGameModeStore();
const gameVersionFilterStore = useGameVersionFilterStore();
const heroId = computed({
  get: () => filters.value.heroId,
  set: (value: string) => (filters.value.heroId = value),
});
const mapId = computed({
  get: () => filters.value.mapId,
  set: (value: string) => (filters.value.mapId = value),
});
const dateFrom = computed({
  get: () => filters.value.dateFrom,
  set: (value: string) => (filters.value.dateFrom = value),
});
const dateTo = computed({
  get: () => filters.value.dateTo,
  set: (value: string) => (filters.value.dateTo = value),
});
const opponentBattletag = computed({
  get: () => filters.value.opponentBattletag,
  set: (value: string) => (filters.value.opponentBattletag = value),
});

// --- Version filter (game patch) --------------------------------------

const allGameVersions = computed(() => filterOptions.value?.gameVersions ?? []);
const selectedGameVersions = computed<string[]>({
  get: () => allGameVersions.value.filter((v) => !gameVersionFilterStore.isExcluded(v)),
  set: (included) => gameVersionFilterStore.setIncluded(allGameVersions.value, included),
});
const gameVersionItems = computed(() =>
  allGameVersions.value.map((v) => ({ value: v, label: v === UNKNOWN_GAME_VERSION ? "Version inconnue" : v })),
);
// A version filter that resolves to zero selected versions must still ask
// the API for *something* (`gameVersion` can't be an empty list -- see
// gameVersionListSchema) -- this placeholder never matches a real
// `matches.gameVersion` value or the `UNKNOWN_GAME_VERSION` sentinel, so it
// correctly yields an empty result set instead of accidentally matching
// everything (an absent filter) or erroring (an empty one).
const NO_VERSION_SELECTED = "__none_selected__";

function onSort(key: string) {
  filtersStore.onSort(key as MatchesSortableColumn);
}

const page = ref(1);
const pageSize = 20;

const accountsStore = useAccountsStore();

// URL <-> store projection (F2): copying the URL reproduces the filtered view.
// The stores above stay the source of truth; see useUrlFilterSync.
const urlFilterSpecs: UrlFilterSpec[] = [
  { name: "heroId", kind: "string" },
  { name: "mapId", kind: "string" },
  { name: "from", kind: "date" },
  { name: "to", kind: "date" },
  { name: "opponent", kind: "string" },
  { name: "sort", kind: "enum", allowed: MATCHES_SORTABLE_COLUMNS },
  { name: "dir", kind: "enum", allowed: ["asc", "desc"] },
  { name: "page", kind: "int" },
  { name: "versions", kind: "csv" },
  { name: "mode", kind: "csv", allowed: GAME_MODE_TAG_KEYS },
  { name: "accounts", kind: "csv" },
];

useUrlFilterSync({
  specs: urlFilterSpecs,
  defaults: {
    heroId: "",
    mapId: "",
    from: "",
    to: "",
    opponent: "",
    sort: "playedAt",
    dir: "desc",
    page: 1,
    // Every version is included by default; the URL only carries the kept subset.
    versions: [...allGameVersions.value],
    mode: [...DEFAULT_GAME_MODE_TAG_KEYS],
    accounts: [],
  },
  read: () => ({
    heroId: heroId.value,
    mapId: mapId.value,
    from: dateFrom.value,
    to: dateTo.value,
    opponent: opponentBattletag.value,
    sort: sortKey.value,
    dir: sortDir.value,
    page: page.value,
    versions: selectedGameVersions.value,
    mode: gameModeStore.activeTags,
    accounts: accountsStore.selected ?? [],
  }),
  write: (values) => {
    if ("heroId" in values) heroId.value = values.heroId as string;
    if ("mapId" in values) mapId.value = values.mapId as string;
    if ("from" in values) dateFrom.value = values.from as string;
    if ("to" in values) dateTo.value = values.to as string;
    if ("opponent" in values) opponentBattletag.value = values.opponent as string;
    if ("sort" in values) sortKey.value = values.sort as MatchesSortableColumn;
    if ("dir" in values) sortDir.value = values.dir as "asc" | "desc";
    if ("versions" in values) gameVersionFilterStore.setIncluded(allGameVersions.value, values.versions as string[]);
    if ("mode" in values) gameModeStore.setTags(values.mode as GameModeTagKey[]);
    if ("accounts" in values) accountsStore.setSelection(values.accounts as string[]);
    if ("page" in values) page.value = values.page as number;
  },
});

// The "result" column (shown as Victoire/Défaite) sorts by the underlying
// `winner` boolean server-side, which isn't its own visible column.
const apiSortBy = computed(() => (sortKey.value === "result" ? "winner" : sortKey.value));

const activeFilters = computed(() => ({
  mode: gameModeStore.modeQueryParam,
  ...(heroId.value ? { heroId: heroId.value } : {}),
  ...(mapId.value ? { mapId: mapId.value } : {}),
  ...(dateFrom.value ? { dateFrom: new Date(dateFrom.value).toISOString() } : {}),
  ...(dateTo.value ? { dateTo: new Date(dateTo.value).toISOString() } : {}),
  ...(opponentBattletag.value ? { opponentBattletag: opponentBattletag.value } : {}),
  // Omitted entirely (not sent as the full list) when nothing's excluded,
  // same reasoning as every other filter above -- keeps "everything
  // checked" indistinguishable from "no version filter" server-side.
  ...(!gameVersionFilterStore.isDefault
    ? {
        gameVersion: (selectedGameVersions.value.length > 0 ? selectedGameVersions.value : [NO_VERSION_SELECTED]).join(
          ",",
        ),
      }
    : {}),
}));

const query = computed(() => ({
  page: page.value,
  pageSize,
  sortBy: apiSortBy.value,
  sortDir: sortDir.value,
  ...activeFilters.value,
}));

const { data: matchesData, pending } = await useApiFetch<MatchListResponse>("/matches", { query });

const { data: authData } = useAuthUser();
const accountsParam = computed(() => accountsScopeParam(accountsStore, authData.value?.user));

// Same filters + sort as the on-screen list, plus the account scope the list
// request carries through useApiFetch -- the export and the page can't diverge
// (spec F4 AC3).
const exportUrl = computed(() =>
  buildExportUrl(config.public.apiBase, "/matches/export.csv", {
    ...activeFilters.value,
    sortBy: apiSortBy.value,
    sortDir: sortDir.value,
    ...(accountsParam.value ? { accounts: accountsParam.value } : {}),
  }),
);

// "Copier le lien" shares the current filtered view: F2 makes the URL
// reproduce it, so the page URL is the link.
const { copy, copied, isSupported: clipboardSupported } = useClipboard({ legacy: true });

function copyShareLink() {
  void copy(window.location.href);
}

// The Ctrl+K palette surfaces the rows of the page you are currently on.
useCommandPaletteEntries(computed(() => matchCommandEntries(matchesData.value?.matches ?? [])));

watch(
  [() => gameModeStore.activeTags, heroId, mapId, dateFrom, dateTo, opponentBattletag, () => gameVersionFilterStore.excluded],
  () => {
    page.value = 1;
  },
);

watch([sortKey, sortDir], () => {
  page.value = 1;
});

// No empty-string item here: reka-ui's Combobox reserves an empty-string
// item value to mean "clear the selection" and throws if a real item uses
// it, breaking the whole dropdown. "Tous les héros"/"Toutes les cartes" is
// instead the select's own placeholder (heroId/mapId stays "") plus its
// built-in clear ("x") button.
const heroItems = computed(() =>
  (filterOptions.value?.heroes ?? []).map((hero) => ({
    value: hero.id,
    label: heroNameIn(hero.name, locale.value),
    aliases: gameNameSearchText(hero.name),
  })),
);
const mapItems = computed(() =>
  (filterOptions.value?.maps ?? []).map((map) => ({
    value: map.id,
    label: mapNameIn(map.name, locale.value),
    aliases: gameNameSearchText(map.name),
  })),
);

// Backs the "joueur croisé" combobox: querying the full opponent list
// upfront used to ship every battletag the user has ever crossed paths
// with and render it all in one dropdown, which could hang or crash the
// tab once that list got large. Search server-side instead, past 3 chars,
// capped at 5 matches (see GET /matches/filters/players).
const opponentSearchTerm = ref("");
const opponentItems = ref<{ value: string; label: string; disabled?: boolean }[]>([]);
const opponentSearchPending = ref(false);
let opponentSearchTimeout: ReturnType<typeof setTimeout> | undefined;

watch(opponentSearchTerm, (rawQuery) => {
  clearTimeout(opponentSearchTimeout);
  opponentSearchTimeout = setTimeout(async () => {
    const term = rawQuery.trim();
    if (term.length < 3) {
      opponentItems.value = [];
      return;
    }
    opponentSearchPending.value = true;
    try {
      const res = await $fetch<PlayerSearchResponse>("/matches/filters/players", {
        baseURL: config.public.apiBase,
        credentials: "include",
        query: { q: term },
      });
      const items: { value: string; label: string; disabled?: boolean }[] = res.players.map((battletag) => ({
        value: battletag,
        label: battletag,
      }));
      if (res.hasMore) {
        items.push({ value: "__more_results__", label: tr("Plus de 5 résultats, précise ton pseudo…"), disabled: true });
      }
      opponentItems.value = items;
    } finally {
      opponentSearchPending.value = false;
    }
  }, 200);
});

const columns = [
  { key: "playedAt", label: "Date", sortable: true },
  { key: "mapName", label: tr("Carte"), sortable: true },
  { key: "gameMode", label: "Mode", sortable: true },
  { key: "heroName", label: tr("Héros"), sortable: true },
  { key: "durationSeconds", label: tr("Durée"), numeric: true, sortable: true },
  { key: "result", label: tr("Résultat"), sortable: true },
  { key: "gameVersion", label: "Version" },
];

function goToMatch(row: Record<string, unknown>) {
  navigateTo(`/matches/${row.id}`);
}
</script>

<template>
  <div class="space-y-6">
    <h1 class="font-heading text-2xl font-semibold">{{ $tr(`Historique des parties`) }}</h1>

    <StatsFormTrackerWidget
      :context="{}"
      :title="$tr(`Forme récente`)"
      modal-title="Suivi de la forme"
      modal-description="Winrate sur l'ensemble de ton compte, selon la fenêtre choisie ci-dessous."
    />

    <div>
      <h2 class="mb-3 font-heading text-lg font-medium">{{ $tr(`Dashboard`) }}</h2>
      <StatsDashboard :filters="activeFilters" />
    </div>

    <UiFilterBar :columns="4">
      <USelectMenu v-model="heroId" value-key="value" :items="heroItems" :filter-fields="['label', 'aliases']" :placeholder="$tr(`Héros`)" clear />
      <USelectMenu v-model="mapId" value-key="value" :items="mapItems" :filter-fields="['label', 'aliases']" :placeholder="$tr(`Carte`)" clear />
      <UInput v-model="dateFrom" type="date" :placeholder="$tr(`Du`)" />
      <UInput v-model="dateTo" type="date" :placeholder="$tr(`Au`)" />
      <USelectMenu
        v-model="opponentBattletag"
        v-model:search-term="opponentSearchTerm"
        value-key="value"
        :items="opponentItems"
        :loading="opponentSearchPending"
        ignore-filter
        :placeholder="$tr(`Joueur croisé`)"
      >
        <template #trailing>
          <UButton
            v-if="opponentBattletag"
            icon="i-heroicons-x-mark"
            size="xs"
            color="neutral"
            variant="link"
            :padded="false"
            @click.stop="opponentBattletag = ''"
          />
          <UIcon v-else name="i-heroicons-chevron-up-down" class="h-4 w-4 text-muted" />
        </template>
        <template #empty>
          {{ opponentSearchTerm.trim().length < 3 ? $tr(`Tape au moins 3 caractères`) : $tr(`Aucun joueur trouvé`) }}
        </template>
      </USelectMenu>

      <div class="flex min-w-0 items-center gap-1.5">
        <USelectMenu
          v-model="selectedGameVersions"
          multiple
          value-key="value"
          :items="gameVersionItems"
          :placeholder="$tr(`Version`)"
          class="min-w-0 flex-1"
        />
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          :title="$tr(`Cocher toutes les versions`)"
          @click="gameVersionFilterStore.includeAll()"
        >
          {{ $tr(`Tout`) }}
        </UButton>
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          :title="$tr(`Décocher toutes les versions`)"
          @click="gameVersionFilterStore.excludeAll(allGameVersions)"
        >
          {{ $tr(`Aucune`) }}
        </UButton>
      </div>
    </UiFilterBar>

    <div class="flex flex-wrap items-center justify-between gap-2">
      <UiFilterResetActions
        :filters-default="filtersStore.isFiltersDefault && gameVersionFilterStore.isDefault"
        :sort-default="filtersStore.isSortDefault"
        @reset-filters="
          filtersStore.resetFilters();
          gameVersionFilterStore.includeAll();
        "
        @reset-sort="filtersStore.resetSort()"
      />
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          :to="exportUrl"
          external
          size="xs"
          color="neutral"
          variant="soft"
          icon="i-heroicons-arrow-down-tray"
          :title="$tr(`Limité aux {MATCH_EXPORT_MAX_ROWS} premières parties`, { MATCH_EXPORT_MAX_ROWS })"
        >
          {{ $tr(`Exporter en CSV`) }}
        </UButton>
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          :icon="copied ? 'i-heroicons-check' : 'i-heroicons-link'"
          :disabled="!clipboardSupported"
          :title="clipboardSupported ? $tr(`Copier le lien de cette vue`) : $tr(`Copie non supportée par ce navigateur`)"
          @click="copyShareLink"
        >
          {{ copied ? $tr(`Lien copié`) : $tr(`Copier le lien`) }}
        </UButton>
      </div>
    </div>

    <UiTableScrollPanel>
      <UiDataTable
        :columns="columns"
        :rows="matchesData?.matches ?? []"
        clickable
        :sort-key="sortKey"
        :sort-dir="sortDir"
        mobile-primary-key="mapName"
        mobile-secondary-key="playedAt"
        mobile-badge-key="result"
        sticky-header
        @row-click="goToMatch"
        @sort="onSort"
      >
        <template #cell-playedAt="{ row }">{{ formatDate(row.playedAt as string) }}</template>
        <template #cell-gameMode="{ row }">{{ $tr(formatGameMode(row.gameMode as never)) }}</template>
        <template #cell-durationSeconds="{ row }">{{ formatDuration(row.durationSeconds as number) }}</template>
        <template #cell-result="{ row }">
          <UiResultBadge :won="Boolean(row.winner)" />
        </template>
        <template #cell-gameVersion="{ row }">
          <span v-if="row.gameVersion" class="font-mono text-xs text-muted">{{ row.gameVersion }}</span>
          <span v-else class="text-xs text-muted">—</span>
        </template>
      </UiDataTable>
    </UiTableScrollPanel>

    <div class="flex justify-center">
      <UPagination
        v-model:page="page"
        :items-per-page="pageSize"
        :total="matchesData?.total ?? 0"
        :disabled="pending"
      />
    </div>
  </div>
</template>
