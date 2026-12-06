<script setup lang="ts">
import { TALENT_ANALYZER_MIN_GAMES_DEFAULT, TALENT_TIERS } from "@hots-stats/shared-types";
import type { HeroListResponse } from "~/types/analytics";
import type { MapHubResponse } from "~/types/maps";
import type { TalentAnalyzerResponse } from "~/types/talent-analyzer";

definePageMeta({ middleware: "auth" });

useSeoMeta({
  title: "Analyseur de talents",
  description: "Le build optimal d'un héros, sur une carte, ou les deux à la fois -- winrate conditionnel par palier.",
  ogTitle: "Analyseur de talents - HotS Analytics",
  ogImage: "/og/talents-index.png",
  twitterCard: "summary_large_image",
  twitterImage: "/og/talents-index.png",
  robots: "noindex, follow",
});

const route = useRoute();
const router = useRouter();
const config = useRuntimeConfig();
const gameModeStore = useGameModeStore();
const accountsStore = useAccountsStore();
const { data: authData } = useAuthUser();

const { scope, saving: scopeSaving, setScope } = useHeroStatsScope();

const heroId = ref((route.query.heroId as string) ?? "");
const mapId = ref((route.query.mapId as string) ?? "");
const minGames = ref(TALENT_ANALYZER_MIN_GAMES_DEFAULT);

// Cross-filtering: picking a hero narrows the Map list to maps that hero has
// actually been played on, and picking a map narrows the Hero list to heroes
// played on that map -- both on top of the global game-mode filter, which
// `useApiFetch` already injects as `mode` for every request below. Both
// selects must also share the exact same `scope` as the toggle above them:
// leaving one on a different scope than the other is what made a hero with
// games show a map with "no games anywhere" for the same combination.
const { data: heroesData } = await useApiFetch<HeroListResponse>("/heroes", {
  query: computed(() => ({ scope: scope.value, ...(mapId.value ? { mapId: mapId.value } : {}) })),
});
const { data: mapsData } = await useApiFetch<MapHubResponse>("/maps", {
  query: computed(() => ({ scope: scope.value, ...(heroId.value ? { heroId: heroId.value } : {}) })),
});

// Enriched selector items: games/winrate/KDA (or recent form for maps) shown
// directly in the dropdown so a player can pick without leaving the menu.
// `rankSelectorOptions` (utils/talentSelectors.ts) then orders both lists
// most-played-first and, once the other select has a value, drops entries with
// zero games -- so picking a hero shows their maps (games for that hero) and
// picking a map shows its heroes, both ranked by games and sorted the same way.
// `disabled` hard-locks heroes/maps with zero recorded games; `reliable`
// (Wilson lower bound close enough to the raw winrate, see utils/wilson.ts)
// only mutes the option -- the data is still real, just not to be trusted yet.
interface HeroSelectItem {
  value: string;
  label: string;
  heroRole: string | null;
  gamesPlayed: number;
  winrate: number;
  kda: number | null;
  reliable: boolean;
  disabled: boolean;
}
interface MapSelectItem {
  value: string;
  label: string;
  gamesPlayed: number;
  winrate: number;
  recentForm: boolean[];
  reliable: boolean;
  disabled: boolean;
}

// No "-- aucun --" placeholder item here: reka-ui's Combobox reserves an
// empty-string item value to mean "clear the selection", so giving one to a
// real item throws on every render of the list (visible as the dropdown's
// items breaking/disappearing once a few are mounted) instead of ever
// selecting it. "No selection" is instead the select's own placeholder
// state (heroId/mapId stays "") plus the built-in clear ("x") button.
const heroOptions = computed<HeroSelectItem[]>(() =>
  rankSelectorOptions(
    (heroesData.value?.heroes ?? []).map((h) => ({
      value: h.heroId,
      label: h.heroName,
      heroRole: h.heroRole,
      gamesPlayed: h.gamesPlayed,
      winrate: h.winrate,
      kda: computeKdaRatio(h.avgKills, h.avgDeaths, h.avgAssists),
      reliable: isStatReliable(h.wins, h.gamesPlayed),
      disabled: h.gamesPlayed === 0,
    })),
    { hideUnplayed: Boolean(mapId.value) },
  ),
);
const mapOptions = computed<MapSelectItem[]>(() =>
  rankSelectorOptions(
    (mapsData.value?.maps ?? []).map((m) => ({
      value: m.mapId,
      label: m.mapName,
      gamesPlayed: m.gamesPlayed,
      winrate: m.winrate,
      recentForm: m.recentForm,
      reliable: isStatReliable(m.wins, m.gamesPlayed),
      disabled: m.gamesPlayed === 0,
    })),
    { hideUnplayed: Boolean(heroId.value) },
  ),
);

const selectedHeroName = computed(() => heroesData.value?.heroes.find((h) => h.heroId === heroId.value)?.heroName ?? "");

const { primary: talentLang } = useTalentLanguage();

type Mode = "hero" | "map" | "both";
const mode = computed<Mode>(() => {
  if (heroId.value && mapId.value) return "both";
  if (heroId.value) return "hero";
  return "map";
});
const modeLabel: Record<Mode, string> = {
  hero: "Héros seul -- build général, toutes cartes",
  map: "Carte seule -- héros les plus forts sur cette carte",
  both: "Héros + Carte -- build optimal sur cette carte précise",
};

// --- Pins: which talent is locked at which tier, narrowing the population every later tier is computed against ---
const pins = ref<TalentPins>(parseTalentPins(route.query.pins));

function togglePin(tier: number, talentId: string, talentName: string) {
  if (pins.value[tier]?.talentId === talentId) {
    const next = { ...pins.value };
    delete next[tier];
    pins.value = next;
    return;
  }
  pins.value = { ...pins.value, [tier]: { talentId, talentName } };
}

function unpinTier(tier: number) {
  const next = { ...pins.value };
  delete next[tier];
  pins.value = next;
}

function resetPins() {
  pins.value = {};
}

watch([heroId, mapId], () => {
  resetPins();
});

const pinsQueryString = computed(() => serializeTalentPins(pins.value));

// Hero, map and pins live in the URL: an analysis can be shared, reloaded or
// reopened. `replace`, not `push`: every pin click would otherwise pile up a
// history entry.
watch([heroId, mapId, pins], () => {
  const query = talentAnalyzerRouteQuery(route.query, { heroId: heroId.value, mapId: mapId.value, pins: pins.value });
  router.replace({ query: query as Record<string, string> });
});

// --- Talent Analyzer fetch: client-only, driven by hero/map/scope/pins/reliability ---
// Same global filters as every `useApiFetch` call (game mode *and* account
// selection), assembled by the same helpers so this one can't drift.
const analyzerQuery = computed(() =>
  heroId.value
    ? buildApiQuery({
        base: {
          heroId: heroId.value,
          ...(mapId.value ? { mapId: mapId.value } : {}),
          scope: scope.value,
          ...(pinsQueryString.value ? { pins: pinsQueryString.value } : {}),
          minGames: minGames.value,
        },
        mode: gameModeStore.modeQueryParam,
        accounts: accountsScopeParam(accountsStore, authData.value?.user),
      })
    : null,
);

const analyzerData = ref<TalentAnalyzerResponse | null>(null);
const analyzerPending = ref(false);
const analyzerError = ref(false);
let analyzerController: AbortController | null = null;

async function loadAnalyzer() {
  // Only the latest request may write: a slower, older response (quick pin
  // clicks, dragging the reliability slider) must never overwrite a newer one.
  analyzerController?.abort();
  const query = analyzerQuery.value;
  if (!query) {
    analyzerController = null;
    analyzerData.value = null;
    analyzerPending.value = false;
    analyzerError.value = false;
    return;
  }
  const controller = new AbortController();
  analyzerController = controller;
  analyzerPending.value = true;
  analyzerError.value = false;
  try {
    const data = await $fetch<TalentAnalyzerResponse>("/talent-analyzer", {
      baseURL: config.public.apiBase,
      credentials: "include",
      query,
      signal: controller.signal,
    });
    if (analyzerController === controller) analyzerData.value = data;
  } catch {
    if (analyzerController === controller) {
      analyzerData.value = null;
      analyzerError.value = true;
    }
  } finally {
    if (analyzerController === controller) analyzerPending.value = false;
  }
}

if (import.meta.client) {
  watch(analyzerQuery, loadAnalyzer, { immediate: true, deep: true });
}

// --- "Carte seule" mode: the heroes played on this map, from the Hero select's
// own list (`/heroes?mapId=`) -- so it follows the scope toggle, the game mode
// and the account selection like the rest of the page. ---
const mapHeroRows = computed(() => {
  const heroes = (heroesData.value?.heroes ?? []).filter((h) => h.gamesPlayed > 0);
  const totalPicks = heroes.reduce((sum, h) => sum + h.gamesPlayed, 0);
  return heroes
    .map((h) => ({
      heroId: h.heroId,
      heroName: h.heroName,
      heroRole: h.heroRole,
      gamesPlayed: h.gamesPlayed,
      winrate: h.winrate,
      pickRate: totalPicks > 0 ? h.gamesPlayed / totalPicks : 0,
      score: wilsonLowerBound(h.wins, h.gamesPlayed),
    }))
    .sort((a, b) => b.score - a.score);
});

function pickHeroFromMeta(pickedHeroId: string) {
  heroId.value = pickedHeroId;
}

function tierData(tier: number) {
  return analyzerData.value?.tiers.find((t) => t.tier === tier) ?? null;
}

function pinnedOption(tier: number) {
  const pin = pins.value[tier];
  if (!pin) return null;
  return tierData(tier)?.options.find((o) => o.talentId === pin.talentId) ?? null;
}

const orderedPins = computed(() =>
  TALENT_TIERS.filter((tier) => pins.value[tier]).map((tier) => ({ tier, ...pins.value[tier]! })),
);

const buildColumns = [
  { key: "rank", label: "#" },
  { key: "build", label: "Build" },
  { key: "winrate", label: "Winrate", numeric: true, sortable: false },
  { key: "gamesPlayed", label: "Parties", numeric: true, sortable: false },
  { key: "code", label: "Code", sortable: false },
];

const buildRows = computed(() =>
  (analyzerData.value?.topBuilds ?? []).map((build, index) => ({
    id: `${index}`,
    rank: index + 1,
    build: build.picks.map((p) => formatTalentName(p.talentName, selectedHeroName.value, talentLang.value)).join(" -> "),
    winrate: build.winrate,
    gamesPlayed: build.gamesPlayed,
    wilsonLowerBound: build.wilsonLowerBound,
    picks: build.picks,
  })),
);

// --- In-game build codes ([T1321231,Stitches]) ---
const pinnedPicks = computed(() => orderedPins.value.map((pin) => ({ tier: pin.tier, talentId: pin.talentId })));

const buildCodeInput = ref("");
const buildCodeError = ref<string | null>(null);

/**
 * Pastes a build code: switches to its hero if needed and pins its talents,
 * so the board shows how that exact build performs (tiers it leaves at 0 stay
 * free). Positions are read against the current patch's talents.
 */
async function loadBuildCode() {
  buildCodeError.value = null;
  const decoded = decodeTalentBuild(buildCodeInput.value);
  if (!decoded) {
    buildCodeError.value = "Code non reconnu -- format attendu : [T1321231,Héros]";
    return;
  }
  const fileName = heroTalentFileName(decoded.hero);
  const hero = fileName ? heroesData.value?.heroes.find((h) => heroTalentFileName(h.heroName) === fileName) : undefined;
  if (!hero) {
    buildCodeError.value = `Héros « ${decoded.hero} » introuvable dans tes statistiques.`;
    return;
  }
  const file = await ensureHeroTalents(hero.heroName);
  if (!file) {
    buildCodeError.value = "Talents de ce héros indisponibles.";
    return;
  }
  const resolved = talentsOfBuild(file, decoded);
  const invalid = decoded.positions.some((position, index) => position !== null && !resolved[index]);
  const next: Partial<Record<number, { talentId: string; talentName: string }>> = {};
  for (const entry of resolved) if (entry) next[entry.tier] = { talentId: entry.talent.id, talentName: entry.talent.id };
  if (heroId.value !== hero.heroId) {
    heroId.value = hero.heroId;
    await nextTick(); // let the hero watcher reset the pins first
  }
  pins.value = next;
  buildCodeInput.value = "";
  if (invalid) buildCodeError.value = "Certaines positions du code n'existent pas au patch actuel : paliers laissés libres.";
}

function applyBuild(row: { picks: { tier: number; talentId: string; talentName: string }[] }) {
  const next: TalentPins = {};
  for (const pick of row.picks) next[pick.tier] = { talentId: pick.talentId, talentName: pick.talentName };
  pins.value = next;
}
</script>

<template>
  <div class="space-y-6">
    <div>
      <h1 class="font-heading text-2xl font-semibold">Analyseur de talents</h1>
      <p class="mt-1 text-sm text-muted">
        Choisis un héros, une carte, ou les deux -- épingle un talent à un palier pour recalculer la suite du build.
      </p>
    </div>

    <UiStatsScopeToggle
      :model-value="scope"
      :loading="scopeSaving"
      personal-description="Uniquement tes propres parties"
      @update:model-value="setScope"
    />

    <div class="space-y-3">
      <div>
        <label class="mb-1.5 block text-xs uppercase tracking-wide text-muted">Héros</label>
        <USelectMenu
          v-model="heroId"
          :items="heroOptions"
          value-key="value"
          label-key="label"
          placeholder="-- aucun --"
          clear
          size="xl"
          class="w-full"
          :ui="{ base: 'h-14 w-full rounded-full px-5 text-base', leadingIcon: 'size-5', trailingIcon: 'size-5', itemLabel: 'w-full', item: 'py-2.5' }"
        >
          <template #item-label="{ item }">
            <div
              class="flex w-full min-w-0 items-center gap-3"
              :class="item.gamesPlayed > 0 && !item.reliable ? 'opacity-60' : ''"
            >
              <HeroesHeroAvatar :hero-id="item.value" :name="item.label" :role="item.heroRole" :size="34" />
              <div class="min-w-0 flex-1">
                <p class="truncate text-base font-medium">{{ item.label }}</p>
                <p v-if="item.gamesPlayed > 0" class="mt-0.5 flex items-center gap-2.5 font-mono text-xs text-muted">
                  <span>{{ item.gamesPlayed }} partie{{ item.gamesPlayed > 1 ? "s" : "" }}</span>
                  <span :class="TONE_TEXT_CLASS[winrateTone(item.winrate)]">{{ formatPercent(item.winrate) }} win</span>
                  <span>KDA {{ formatKda(item.kda) }}</span>
                </p>
                <p v-else class="mt-0.5 text-xs text-muted">Aucune partie</p>
              </div>
              <UIcon
                v-if="item.gamesPlayed > 0 && !item.reliable"
                name="i-heroicons-exclamation-triangle"
                class="h-4 w-4 shrink-0 text-accent"
                title="Échantillon faible"
              />
            </div>
          </template>
        </USelectMenu>
      </div>
      <div>
        <label class="mb-1.5 block text-xs uppercase tracking-wide text-muted">Carte</label>
        <USelectMenu
          v-model="mapId"
          :items="mapOptions"
          value-key="value"
          label-key="label"
          placeholder="-- aucune --"
          clear
          size="xl"
          class="w-full"
          :ui="{ base: 'h-14 w-full rounded-full px-5 text-base', leadingIcon: 'size-5', trailingIcon: 'size-5', itemLabel: 'w-full', item: 'py-2.5' }"
        >
          <template #item-label="{ item }">
            <div
              class="flex w-full min-w-0 items-center gap-3"
              :class="item.gamesPlayed > 0 && !item.reliable ? 'opacity-60' : ''"
            >
              <span class="flex h-[34px] w-[34px] shrink-0 items-center justify-center rounded-full bg-border/60 text-muted">
                <UIcon name="i-heroicons-map" class="h-5 w-5" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="truncate text-base font-medium">{{ item.label }}</p>
                <div v-if="item.gamesPlayed > 0" class="mt-0.5 flex items-center gap-2.5 font-mono text-xs text-muted">
                  <span>{{ item.gamesPlayed }} partie{{ item.gamesPlayed > 1 ? "s" : "" }}</span>
                  <span :class="TONE_TEXT_CLASS[winrateTone(item.winrate)]">{{ formatPercent(item.winrate) }} win</span>
                  <span v-if="item.recentForm.length > 0" class="flex items-center gap-[3px]">
                    <span
                      v-for="(win, formIndex) in item.recentForm.slice(-5)"
                      :key="formIndex"
                      class="h-2 w-2 rounded-[2px]"
                      :class="win ? 'bg-success' : 'bg-danger'"
                    />
                  </span>
                </div>
                <p v-else class="mt-0.5 text-xs text-muted">Aucune partie</p>
              </div>
              <UIcon
                v-if="item.gamesPlayed > 0 && !item.reliable"
                name="i-heroicons-exclamation-triangle"
                class="h-4 w-4 shrink-0 text-accent"
                title="Échantillon faible"
              />
            </div>
          </template>
        </USelectMenu>
      </div>
    </div>
    <p class="text-xs text-muted">
      <UIcon name="i-heroicons-adjustments-horizontal" class="mr-1 inline h-3.5 w-3.5" />{{ modeLabel[mode] }}
      <span v-if="analyzerData && heroId"> -- {{ analyzerData.gamesPlayed }} parties correspondantes</span>
    </p>

    <div class="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3 sm:flex-row sm:items-center">
      <form class="flex min-w-0 flex-1 items-center gap-2" @submit.prevent="loadBuildCode">
        <UIcon name="i-heroicons-clipboard-document-list" class="h-4 w-4 shrink-0 text-muted" />
        <UInput
          v-model="buildCodeInput"
          size="sm"
          class="min-w-0 flex-1"
          placeholder="Coller un code de build : [T1321231,Stitches]"
          aria-label="Code de build à charger"
        />
        <UButton type="submit" size="sm" color="neutral" variant="soft" :disabled="!buildCodeInput.trim()">Charger</UButton>
      </form>
      <TalentLanguageToggle class="self-end sm:self-auto" />
    </div>
    <p v-if="buildCodeError" class="-mt-3 text-xs text-accent">{{ buildCodeError }}</p>

    <!-- Carte seule: pas de héros choisi -> table méta, chaque héros ouvre son board -->
    <div v-if="mode === 'map'">
      <UiStateCard v-if="!mapId" state="empty" message="Choisis un héros, une carte, ou les deux pour démarrer une analyse." />
      <UiStateCard v-else-if="mapHeroRows.length === 0" state="empty" message="Aucune partie sur cette carte avec ces filtres." />
      <UiPanel v-else title="Héros les plus forts sur cette carte" :count="mapHeroRows.length">
        <UiTableScrollPanel max-height="50vh">
        <UiDataTable
          :columns="[
            { key: 'heroName', label: 'Héros' },
            { key: 'heroRole', label: 'Rôle' },
            { key: 'winrate', label: 'Winrate', numeric: true },
            { key: 'pickRate', label: 'Pickrate', numeric: true },
            { key: 'gamesPlayed', label: 'Parties', numeric: true },
          ]"
          :rows="mapHeroRows"
          row-key="heroId"
          clickable
          mobile-secondary-key="heroRole"
          mobile-badge-key="winrate"
          @row-click="(row) => pickHeroFromMeta(row.heroId as string)"
        >
          <template #cell-heroRole="{ row }">{{ formatHeroRole(row.heroRole as string | null) }}</template>
          <template #cell-winrate="{ row }">
            <span :class="TONE_TEXT_CLASS[winrateTone(row.winrate as number)]">
              {{ formatPercent(row.winrate as number) }}
            </span>
          </template>
          <template #cell-pickRate="{ row }">{{ formatPercent(row.pickRate as number) }}</template>
        </UiDataTable>
        </UiTableScrollPanel>
        <p class="mt-3 text-xs text-muted">Clique un héros pour voir son board de talents sur cette carte.</p>
      </UiPanel>
    </div>

    <!-- Héros seul / Héros + carte: board de talents -->
    <template v-else>
      <!-- Fil du build -->
      <div v-if="orderedPins.length > 0" class="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface p-3">
        <span class="text-xs uppercase tracking-wide text-muted">Build en cours</span>
        <template v-for="(pin, index) in orderedPins" :key="pin.tier">
          <UIcon v-if="index > 0" name="i-heroicons-arrow-right" class="h-3.5 w-3.5 text-muted" />
          <button
            type="button"
            class="flex items-center gap-1.5 rounded-full bg-brand/15 px-2.5 py-1 text-xs font-medium text-brand"
            @click="unpinTier(pin.tier)"
          >
            <span>P{{ pin.tier }} -- {{ formatTalentName(pin.talentName, selectedHeroName, talentLang) }}</span>
            <UIcon name="i-heroicons-x-mark" class="h-3 w-3" />
          </button>
        </template>
        <TalentBuildCodeButton class="ml-auto" :hero-name="selectedHeroName" :picks="pinnedPicks" label="Copier le code" />
        <UButton
          size="xs"
          color="neutral"
          variant="soft"
          icon="i-heroicons-arrow-path"
          @click="resetPins"
        >
          Réinitialiser
        </UButton>
      </div>

      <UiStateCard v-if="!heroId" state="empty" message="Choisis un héros pour démarrer une analyse." />

      <template v-else>
        <!-- Fiabilité -->
        <div class="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3 sm:flex-row sm:items-center sm:justify-between">
          <div class="flex items-center gap-2 text-xs text-muted">
            <UIcon name="i-heroicons-shield-check" class="h-4 w-4" />
            Fiabilité stricte -- masque visuellement les talents joués moins de {{ minGames }} fois
          </div>
          <input v-model.number="minGames" type="range" min="5" max="50" step="5" class="w-full accent-brand sm:w-48" />
        </div>
        <p class="flex items-center gap-1.5 text-[11px] text-muted">
          <span class="inline-block h-2 w-px shrink-0 bg-foreground/70" />
          le trait vertical sur chaque barre marque la borne basse de Wilson (95%) -- le classement se fie à ce
          trait, pas au winrate affiché, pour ne jamais laisser un talent joué une fois passer devant un build éprouvé.
        </p>

        <div v-if="analyzerError" class="space-y-2">
          <UiStateCard state="error" message="L'analyse n'a pas pu être chargée." />
          <UButton size="sm" color="neutral" variant="soft" icon="i-heroicons-arrow-path" @click="loadAnalyzer">Réessayer</UButton>
        </div>

        <UiStateCard v-else-if="analyzerPending && !analyzerData" state="loading" />

        <div v-else class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          <div v-for="tier in TALENT_TIERS" :key="tier" class="rounded-lg border border-border bg-surface p-3">
            <h3 class="mb-2 font-heading text-sm font-medium text-muted">Palier {{ tier }}</h3>

            <div v-if="pinnedOption(tier)" class="rounded-md border border-brand/40 bg-brand/10 p-2.5">
              <UiTalentLabel class="text-sm font-medium" :talent-name="pinnedOption(tier)!.talentName" :hero-name="selectedHeroName" :size="28" show-alternatives />
              <p class="mt-1 font-mono text-xs text-muted">
                {{ formatPercent(pinnedOption(tier)!.winrate) }} win -- {{ pinnedOption(tier)!.picks }} parties (100% du palier)
              </p>
              <UButton
                size="xs"
                color="neutral"
                variant="soft"
                icon="i-heroicons-lock-open"
                class="mt-2"
                @click="unpinTier(tier)"
              >
                Déverrouiller
              </UButton>
            </div>

            <div v-else-if="(tierData(tier)?.options.length ?? 0) === 0" class="text-xs text-muted">Aucune donnée.</div>

            <ul v-else class="space-y-2">
              <li
                v-for="option in tierData(tier)!.options"
                :key="option.talentId"
                class="rounded-md border border-border p-2"
                :class="option.reliable ? '' : 'opacity-60'"
              >
                <div class="flex items-start justify-between gap-2">
                  <UiTalentLabel class="text-xs font-medium leading-tight" :talent-name="option.talentName" :hero-name="selectedHeroName" :size="28" />
                  <button
                    type="button"
                    class="shrink-0 rounded-full p-1 text-muted transition-colors hover:bg-brand/15 hover:text-brand"
                    title="Épingler"
                    @click="togglePin(tier, option.talentId, option.talentName)"
                  >
                    <UIcon name="i-heroicons-lock-closed" class="h-3.5 w-3.5" />
                  </button>
                </div>
                <UTooltip
                  :text="`Borne basse de Wilson (95%) : ${formatPercent(option.wilsonLowerBound)} -- winrate garanti au-delà de ce trait avec ${option.picks} parties observées`"
                  :content="{ side: 'top' }"
                >
                  <div class="mt-1.5">
                    <UiWinrateBar :winrate="option.winrate" :marker="option.wilsonLowerBound" :games="option.picks" size="sm" />
                  </div>
                </UTooltip>
                <div class="mt-1 flex items-center justify-between font-mono text-[11px] text-muted">
                  <span :class="TONE_TEXT_CLASS[sampledWinrateTone(option.winrate, option.picks)]">{{ formatPercent(option.winrate) }} win</span>
                  <span>{{ formatPercent(option.pickRate) }} pick · {{ option.picks }}</span>
                </div>
                <p v-if="!option.reliable" class="mt-1 flex items-center gap-1 text-[10px] text-accent">
                  <UIcon name="i-heroicons-exclamation-triangle" class="h-3 w-3" />échantillon faible
                </p>
              </li>
            </ul>
          </div>
        </div>

        <div v-if="buildRows.length > 1" class="rounded-lg border border-border bg-surface p-4">
          <h2 class="mb-1 font-heading text-sm font-medium">Carte des builds</h2>
          <p class="mb-3 text-xs text-muted">
            Le build le mieux classé, puis ce que chaque variante change par rapport à lui. « Appliquer » épingle tout
            le build dans le board ci-dessus.
          </p>
          <TalentBuildMap :builds="analyzerData?.topBuilds ?? []" :hero-name="selectedHeroName" @apply="applyBuild" />
        </div>

        <UiPanel title="Top builds complets" :count="buildRows.length">
          <UiDataTable :columns="buildColumns" :rows="buildRows" row-key="id" clickable @row-click="(row) => applyBuild(row as (typeof buildRows)[number])">
            <template #cell-code="{ row }">
              <TalentBuildCodeButton
                :hero-name="selectedHeroName"
                :picks="(row.picks as (typeof buildRows)[number]['picks']).map((p) => ({ tier: p.tier, talentId: p.talentId }))"
              />
            </template>
            <template #cell-winrate="{ row }">
              <span :class="TONE_TEXT_CLASS[winrateTone(row.winrate as number)]">
                {{ formatPercent(row.winrate as number) }}
              </span>
            </template>
          </UiDataTable>
          <p class="mt-3 text-xs text-muted">
            Triés par borne basse de Wilson (95%), pas par winrate brut -- un build gagné une fois ne passe pas devant
            un build éprouvé. Clique une ligne pour l'épingler entièrement, ou copie son code de build pour le charger
            en jeu (à coller dans le chat).
          </p>
        </UiPanel>
      </template>
    </template>
  </div>
</template>
