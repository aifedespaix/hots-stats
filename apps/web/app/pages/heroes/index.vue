<script setup lang="ts">
const tr = useT();
const heroRoleName = useHeroRoleName();
import type { HeroListResponse, HeroStats } from "~/types/analytics";
import { HEROES_SORTABLE_COLUMNS } from "~/stores/useHeroesFiltersStore";
import { DEFAULT_GAME_MODE_TAG_KEYS, GAME_MODE_TAG_KEYS, type GameModeTagKey } from "~/utils/gameModeTags";
import type { UrlFilterSpec } from "~/utils/urlFilters";

definePageMeta({ middleware: "auth" });

useSeoMeta({
  title: "Héros",
  description:
    "Statistiques détaillées par héros : winrate, KDA moyen et participation aux kills sur toutes tes parties Heroes of the Storm.",
  ogTitle: "Héros - HotS Analytics",
  ogDescription:
    "Statistiques détaillées par héros : winrate, KDA moyen et participation aux kills sur toutes tes parties Heroes of the Storm.",
  ogImage: "/og/heroes-index.png",
  twitterCard: "summary_large_image",
  twitterImage: "/og/heroes-index.png",
  robots: "noindex, follow",
});

const filtersStore = useHeroesFiltersStore();
const { filters, sortKey, sortDir } = storeToRefs(filtersStore);
const search = computed({
  get: () => filters.value.search,
  set: (value: string) => (filters.value.search = value),
});
const onSort = filtersStore.onSort;

const { scope, saving: scopeSaving, setScope } = useHeroStatsScope();
const gameModeStore = useGameModeStore();

const query = computed(() => ({
  mode: gameModeStore.modeQueryParam,
  scope: scope.value,
}));

const { data } = await useApiFetch<HeroListResponse>("/heroes", { query });

const sortedHeroes = computed(() => {
  const searchTerm = search.value.trim().toLowerCase();
  const heroes = (data.value?.heroes ?? []).filter((hero) =>
    searchTerm ? gameNameMatches(hero.heroName, searchTerm) : true,
  );
  return sortByKey(heroes, sortKey.value as keyof HeroStats, sortDir.value);
});

// Pagination slices sortedHeroes, which is already filtered by `search` -
// the search box keeps matching across the whole list, not just the current page.
const { page, pageSize, total, paginated: pagedHeroes } = usePagination(sortedHeroes, 20);

const accountsStore = useAccountsStore();

// URL <-> store projection (F2): copying the URL reproduces the filtered view.
const urlFilterSpecs: UrlFilterSpec[] = [
  { name: "q", kind: "string" },
  { name: "sort", kind: "enum", allowed: HEROES_SORTABLE_COLUMNS },
  { name: "dir", kind: "enum", allowed: ["asc", "desc"] },
  { name: "page", kind: "int" },
  { name: "mode", kind: "csv", allowed: GAME_MODE_TAG_KEYS },
  { name: "accounts", kind: "csv" },
];

useUrlFilterSync({
  specs: urlFilterSpecs,
  defaults: { q: "", sort: "gamesPlayed", dir: "desc", page: 1, mode: [...DEFAULT_GAME_MODE_TAG_KEYS], accounts: [] },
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
    if ("sort" in values) sortKey.value = values.sort as string;
    if ("dir" in values) sortDir.value = values.dir as "asc" | "desc";
    if ("page" in values) page.value = values.page as number;
    if ("mode" in values) gameModeStore.setTags(values.mode as GameModeTagKey[]);
    if ("accounts" in values) accountsStore.setSelection(values.accounts as string[]);
  },
});

watch([() => gameModeStore.activeTags, search], () => {
  page.value = 1;
});

const columns = [
  { key: "heroName", label: tr("Héros"), sortable: true },
  { key: "heroRole", label: tr("Rôle"), sortable: true },
  { key: "gamesPlayed", label: tr("Parties"), numeric: true, sortable: true },
  { key: "winrate", label: "Winrate", numeric: true, sortable: true },
  { key: "kda", label: "KDA", numeric: true },
  { key: "avgKillParticipation", label: "Participation", numeric: true, sortable: true },
];

function goToHero(row: Record<string, unknown>) {
  navigateTo(`/heroes/${row.heroId}`);
}
</script>

<template>
  <div class="space-y-6">
    <h1 class="font-heading text-2xl font-semibold">{{ $tr(`Héros`) }}</h1>

    <UiStatsScopeToggle
      :model-value="scope"
      :loading="scopeSaving"
      personal-description="Uniquement tes propres parties"
      @update:model-value="setScope"
    />

    <UiSearchInput v-model="search" :placeholder="$tr(`Rechercher un héros`)" />

    <UiFilterResetActions
      :filters-default="filtersStore.isFiltersDefault"
      :sort-default="filtersStore.isSortDefault"
      @reset-filters="filtersStore.resetFilters()"
      @reset-sort="filtersStore.resetSort()"
    />

    <UiGlobalScopeBadge :scope="scope" :label="$tr(`Toute la communauté`)">
      <UiTableScrollPanel>
      <UiDataTable
        :columns="columns"
        :rows="pagedHeroes"
        row-key="heroId"
        clickable
        :sort-key="sortKey"
        :sort-dir="sortDir"
        mobile-secondary-key="heroRole"
        mobile-badge-key="winrate"
        sticky-header
        @row-click="goToHero"
        @sort="onSort"
      >
        <template #cell-heroName="{ row }">
          <div class="flex items-center gap-2.5">
            <HeroesHeroAvatar :hero-id="row.heroId as string" :name="row.heroName as string" :role="row.heroRole as string | null" :size="28" />
            <span class="truncate">{{ row.heroName }}</span>
          </div>
        </template>
        <template #cell-heroRole="{ row }">{{ heroRoleName(row.heroRole as string | null) }}</template>
        <template #cell-winrate="{ row }">
          <span :class="TONE_TEXT_CLASS[sampledWinrateTone(row.winrate as number, row.gamesPlayed as number)]">
            {{ formatPercent(row.winrate as number) }}
          </span>
        </template>
        <template #cell-kda="{ row }">
          {{ formatAvg(row.avgKills as number) }} / {{ formatAvg(row.avgDeaths as number) }} /
          {{ formatAvg(row.avgAssists as number) }}
        </template>
        <template #cell-avgKillParticipation="{ row }">
          {{ formatPercent(row.avgKillParticipation as number) }}
        </template>
      </UiDataTable>
      </UiTableScrollPanel>

      <div v-if="total > pageSize" class="mt-4 flex justify-center">
        <UPagination v-model:page="page" :items-per-page="pageSize" :total="total" />
      </div>
    </UiGlobalScopeBadge>
  </div>
</template>
