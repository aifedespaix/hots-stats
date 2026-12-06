<script setup lang="ts">
const tr = useT();
const heroRoleName = useHeroRoleName();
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
  /** Every language's name: the menu's search matches it ("Luisaile" finds Brightwing). */
  aliases: string;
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
  aliases: string;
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
      aliases: gameNameSearchText(h.heroName),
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
      aliases: gameNameSearchText(m.mapName),
      gamesPlayed: m.gamesPlayed,
      winrate: m.winrate,
      recentForm: m.recentForm,
      reliable: isStatReliable(m.wins, m.gamesPlayed),
      disabled: m.gamesPlayed === 0,
    })),
    { hideUnplayed: Boolean(heroId.value) },
  ),
);

const selectedMapName = computed(() => mapsData.value?.maps.find((m) => m.mapId === mapId.value)?.mapName ?? null);
const selectedHeroName = computed(() => heroesData.value?.heroes.find((h) => h.heroId === heroId.value)?.heroName ?? "");

const { primary: talentLang } = useTalentLanguage();

type Mode = "hero" | "map" | "both";
const mode = computed<Mode>(() => {
  if (heroId.value && mapId.value) return "both";
  if (heroId.value) return "hero";
  return "map";
});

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

// --- Version filter: only games since the hero's last talent change ---
// Stats mixing a talent's old and new versions describe neither; the talent
// data knows when each talent last changed (`changedIn`).
const { file: heroTalentFile } = useHeroTalents(selectedHeroName);
const heroLastChange = computed(() => heroLastTalentChange(heroTalentFile.value));
const sinceHeroChange = ref(route.query.since === "change");
const minBuild = computed(() => (sinceHeroChange.value && heroLastChange.value ? buildOfVersion(heroLastChange.value) : null));

/** A talent whose winrate on the chosen map differs from all maps by this much gets a ▲/▼ badge. */
const MAP_EFFECT_POINTS = 0.05;

/** Below this many analyzed games, every recommendation is fragile. */
const LOW_SAMPLE_GAMES = 50;

// Hero, map and pins live in the URL: an analysis can be shared, reloaded or
// reopened. `replace`, not `push`: every pin click would otherwise pile up a
// history entry.
watch([heroId, mapId, pins, sinceHeroChange], () => {
  const query = talentAnalyzerRouteQuery(route.query, { heroId: heroId.value, mapId: mapId.value, pins: pins.value });
  delete query.since;
  if (sinceHeroChange.value) query.since = "change";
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
          ...(minBuild.value ? { minBuild: minBuild.value } : {}),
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
    buildCodeError.value = tr("Code non reconnu -- format attendu : [T1321231,Héros]");
    return;
  }
  const fileName = heroTalentFileName(decoded.hero);
  const hero = fileName ? heroesData.value?.heroes.find((h) => heroTalentFileName(h.heroName) === fileName) : undefined;
  if (!hero) {
    buildCodeError.value = tr("Héros « {hero} » introuvable dans tes statistiques.", { hero: decoded.hero });
    return;
  }
  const file = await ensureHeroTalents(hero.heroName);
  if (!file) {
    buildCodeError.value = tr("Talents de ce héros indisponibles.");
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
  if (invalid) buildCodeError.value = tr("Certaines positions du code n'existent pas au patch actuel : paliers laissés libres.");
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
      <h1 class="font-heading text-2xl font-semibold">{{ $tr(`Analyseur de talents`) }}</h1>
      <p class="mt-1 text-sm text-muted">
        {{ $tr(`Choisis un héros (et une carte si tu veux) : tu obtiens le build qui gagne le plus, puis tu peux explorer palier par palier.`) }}
      </p>
    </div>

    <UiStatsScopeToggle
      :model-value="scope"
      :loading="scopeSaving"
      personal-description="Uniquement tes propres parties"
      @update:model-value="setScope"
    />

    <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
      <div>
        <label class="mb-1.5 block text-xs uppercase tracking-wide text-muted">{{ $tr(`Héros`) }}</label>
        <USelectMenu
          v-model="heroId"
          :items="heroOptions"
          :filter-fields="['label', 'aliases']"
          value-key="value"
          label-key="label"
          :placeholder="$tr(`-- aucun --`)"
          clear
          size="xl"
          class="w-full"
          :ui="{ base: 'h-12 w-full rounded-full px-5 text-base', leadingIcon: 'size-5', trailingIcon: 'size-5', itemLabel: 'w-full', item: 'py-2.5' }"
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
                  <span>{{ item.gamesPlayed }} {{ $tr(`partie`) }}{{ item.gamesPlayed > 1 ? "s" : "" }}</span>
                  <span :class="TONE_TEXT_CLASS[winrateTone(item.winrate)]">{{ formatPercent(item.winrate) }} {{ $tr(`win`) }}</span>
                  <span>{{ $tr(`KDA`) }} {{ formatKda(item.kda) }}</span>
                </p>
                <p v-else class="mt-0.5 text-xs text-muted">{{ $tr(`Aucune partie`) }}</p>
              </div>
              <UIcon
                v-if="item.gamesPlayed > 0 && !item.reliable"
                name="i-heroicons-exclamation-triangle"
                class="h-4 w-4 shrink-0 text-accent"
                :title="$tr(`Échantillon faible`)"
              />
            </div>
          </template>
        </USelectMenu>
      </div>
      <div>
        <label class="mb-1.5 block text-xs uppercase tracking-wide text-muted">{{ $tr(`Carte`) }}</label>
        <USelectMenu
          v-model="mapId"
          :items="mapOptions"
          :filter-fields="['label', 'aliases']"
          value-key="value"
          label-key="label"
          :placeholder="$tr(`-- aucune --`)"
          clear
          size="xl"
          class="w-full"
          :ui="{ base: 'h-12 w-full rounded-full px-5 text-base', leadingIcon: 'size-5', trailingIcon: 'size-5', itemLabel: 'w-full', item: 'py-2.5' }"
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
                  <span>{{ item.gamesPlayed }} {{ $tr(`partie`) }}{{ item.gamesPlayed > 1 ? "s" : "" }}</span>
                  <span :class="TONE_TEXT_CLASS[winrateTone(item.winrate)]">{{ formatPercent(item.winrate) }} {{ $tr(`win`) }}</span>
                  <span v-if="item.recentForm.length > 0" class="flex items-center gap-[3px]">
                    <span
                      v-for="(win, formIndex) in item.recentForm.slice(-5)"
                      :key="formIndex"
                      class="h-2 w-2 rounded-[2px]"
                      :class="win ? 'bg-success' : 'bg-danger'"
                    />
                  </span>
                </div>
                <p v-else class="mt-0.5 text-xs text-muted">{{ $tr(`Aucune partie`) }}</p>
              </div>
              <UIcon
                v-if="item.gamesPlayed > 0 && !item.reliable"
                name="i-heroicons-exclamation-triangle"
                class="h-4 w-4 shrink-0 text-accent"
                :title="$tr(`Échantillon faible`)"
              />
            </div>
          </template>
        </USelectMenu>
      </div>
    </div>

    <!-- Outils secondaires: code de build, langue, options -->
    <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
      <form class="flex min-w-0 flex-1 items-center gap-2" @submit.prevent="loadBuildCode">
        <UInput
          v-model="buildCodeInput"
          size="sm"
          icon="i-heroicons-clipboard-document-list"
          class="min-w-0 flex-1"
          :placeholder="$tr(`Coller un code de build du jeu : [T1321231,Stitches]`)"
          :aria-label="$tr(`Code de build à charger`)"
        />
        <UButton type="submit" size="sm" color="neutral" variant="soft" :disabled="!buildCodeInput.trim()">{{ $tr(`Charger`) }}</UButton>
      </form>
      <div class="flex items-center gap-2 self-end sm:self-auto">
        <UPopover :content="{ align: 'end', sideOffset: 6 }">
          <UButton size="sm" color="neutral" variant="ghost" icon="i-heroicons-adjustments-horizontal">{{ $tr(`Options`) }}</UButton>
          <template #content>
            <div class="w-72 space-y-2 p-3">
              <label for="talent-min-games" class="block text-xs font-medium">
                {{ $tr(`Griser les talents joués moins de`) }} {{ minGames }} {{ $tr(`fois`) }}
              </label>
              <input id="talent-min-games" v-model.number="minGames" type="range" min="5" max="50" step="5" class="w-full accent-brand">
              <p class="text-[11px] text-muted">
                {{ $tr(`Les talents et builds sont classés par winrate « prudent » : à winrate égal, celui joué le plus souvent passe devant. Un talent gagné une seule fois ne peut donc pas arriver premier.`) }}
              </p>
            </div>
          </template>
        </UPopover>
      </div>
    </div>
    <p v-if="buildCodeError" class="-mt-3 text-xs text-accent">{{ buildCodeError }}</p>

    <!-- Carte seule: pas de héros choisi -> table méta, chaque héros ouvre son board -->
    <div v-if="mode === 'map'">
      <UiStateCard v-if="!mapId" state="empty" :message="$tr(`Choisis un héros, une carte, ou les deux pour démarrer une analyse.`)" />
      <UiStateCard v-else-if="mapHeroRows.length === 0" state="empty" :message="$tr(`Aucune partie sur cette carte avec ces filtres.`)" />
      <UiPanel v-else :title="$tr(`Héros les plus forts sur cette carte`)" :count="mapHeroRows.length">
        <UiTableScrollPanel max-height="50vh">
        <UiDataTable
          :columns="[
            { key: 'heroName', label: $tr(`Héros`) },
            { key: 'heroRole', label: $tr(`Rôle`) },
            { key: 'winrate', label: $tr(`Winrate`), numeric: true },
            { key: 'pickRate', label: 'Pickrate', numeric: true },
            { key: 'gamesPlayed', label: $tr(`Parties`), numeric: true },
          ]"
          :rows="mapHeroRows"
          row-key="heroId"
          clickable
          mobile-secondary-key="heroRole"
          mobile-badge-key="winrate"
          @row-click="(row) => pickHeroFromMeta(row.heroId as string)"
        >
          <template #cell-heroRole="{ row }">{{ heroRoleName(row.heroRole as string | null) }}</template>
          <template #cell-winrate="{ row }">
            <span :class="TONE_TEXT_CLASS[winrateTone(row.winrate as number)]">
              {{ formatPercent(row.winrate as number) }}
            </span>
          </template>
          <template #cell-pickRate="{ row }">{{ formatPercent(row.pickRate as number) }}</template>
        </UiDataTable>
        </UiTableScrollPanel>
        <p class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span>{{ $tr(`Clique un héros pour voir ses talents sur cette carte.`) }}</span>
          <NuxtLink :to="`/maps/${mapId}`" class="text-brand hover:underline">{{ $tr(`Tout sur cette carte`) }}</NuxtLink>
        </p>
      </UiPanel>
    </div>

    <!-- Héros seul / Héros + carte -->
    <template v-else>
      <UiStateCard v-if="!heroId" state="empty" :message="$tr(`Choisis un héros pour démarrer une analyse.`)" />

      <template v-else>
        <!-- Résumé de ce qui est analysé -->
        <div class="space-y-2 rounded-lg border border-border bg-surface p-3">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            <span class="font-medium">{{ selectedHeroName }}</span>
            <span class="text-muted">·</span>
            <span class="text-muted">{{ selectedMapName ?? $tr(`Toutes les cartes`) }}</span>
            <span class="text-muted">·</span>
            <span class="text-muted">{{ scope === "personal" ? $tr(`Tes parties`) : "Toute l'app" }}</span>
            <template v-if="analyzerData">
              <span class="text-muted">·</span>
              <span class="font-mono">{{ analyzerData.gamesPlayed }} {{ $tr(`partie`) }}{{ analyzerData.gamesPlayed > 1 ? "s" : "" }}</span>
              <span class="text-muted">·</span>
              <span class="font-mono" :title="$tr(`Moyenne de référence : les winrates des talents sont colorés par rapport à elle`)">
                {{ formatPercent(analyzerData.winrate) }} {{ $tr(`de victoires`) }}
              </span>
              <span v-if="orderedPins.length > 0" class="text-xs text-muted">{{ $tr(`(avec les talents épinglés)`) }}</span>
            </template>
          </div>
          <p v-if="analyzerData?.lastPlayedAt" class="text-xs text-muted">
            {{ $tr(`Dernière partie analysée :`) }} {{ formatDate(analyzerData.lastPlayedAt) }}<template v-if="analyzerData.latestGameVersion">
              {{ $tr(`(patch`) }} {{ patchLabel(analyzerData.latestGameVersion) }})</template>
          </p>
          <div v-if="heroLastChange" class="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>{{ $tr(`Versions :`) }}</span>
            <UiPillTabs
              :model-value="sinceHeroChange ? 'change' : 'all'"
              :options="[
                { value: 'all', label: $tr(`Toutes`) },
                { value: 'change', label: $tr(`Depuis la dernière modif. des talents ({v})`, { v: patchLabel(heroLastChange) }) },
              ]"
              @update:model-value="sinceHeroChange = $event === 'change'"
            />
          </div>
          <div v-if="analyzerData && analyzerData.gamesPlayed < LOW_SAMPLE_GAMES" class="flex flex-wrap items-center gap-2 text-xs text-accent">
            <UIcon name="i-heroicons-exclamation-triangle" class="h-4 w-4" />
            <span>{{ $tr(`Peu de parties : les recommandations ci-dessous sont fragiles.`) }}</span>
            <UButton v-if="scope === 'personal'" size="xs" color="neutral" variant="soft" @click="setScope('global')">
              {{ $tr(`Voir les parties de toute l'app`) }}
            </UButton>
          </div>
        </div>

        <!-- Build en cours (talents épinglés) -->
        <div v-if="orderedPins.length > 0" class="flex flex-wrap items-center gap-2 rounded-lg border border-brand/40 bg-brand/5 p-3">
          <span class="text-xs uppercase tracking-wide text-muted">{{ $tr(`Talents épinglés`) }}</span>
          <template v-for="(pin, index) in orderedPins" :key="pin.tier">
            <UIcon v-if="index > 0" name="i-heroicons-arrow-right" class="h-3.5 w-3.5 text-muted" />
            <button
              type="button"
              class="flex items-center gap-1.5 rounded-full bg-brand/15 px-2.5 py-1 text-xs font-medium text-brand"
              :aria-label="$tr(`Désépingler le palier {tier}`, { tier: pin.tier })"
              @click="unpinTier(pin.tier)"
            >
              <span>P{{ pin.tier }} -- {{ formatTalentName(pin.talentName, selectedHeroName, talentLang) }}</span>
              <UIcon name="i-heroicons-x-mark" class="h-3 w-3" />
            </button>
          </template>
          <TalentBuildCodeButton class="ml-auto" :hero-name="selectedHeroName" :picks="pinnedPicks" :label="$tr(`Copier le code`)" />
          <UButton size="xs" color="neutral" variant="soft" icon="i-heroicons-arrow-path" @click="resetPins">{{ $tr(`Tout désépingler`) }}</UButton>
        </div>

        <div v-if="analyzerError" class="space-y-2">
          <UiStateCard state="error" :message="$tr(`L'analyse n'a pas pu être chargée.`)" />
          <UButton size="sm" color="neutral" variant="soft" icon="i-heroicons-arrow-path" @click="loadAnalyzer">{{ $tr(`Réessayer`) }}</UButton>
        </div>

        <UiStateCard v-else-if="analyzerPending && !analyzerData" state="loading" />

        <template v-else-if="analyzerData">
          <!-- 1. La réponse: le build recommandé et ses variantes -->
          <section class="rounded-lg border border-border bg-surface p-4" aria-labelledby="talents-build-map">
            <h2 id="talents-build-map" class="mb-1 font-heading text-base font-medium">{{ $tr(`Carte des builds`) }}</h2>
            <p class="mb-3 text-xs text-muted">
              {{ $tr(`Le build qui gagne le plus, puis ce que chaque variante change par rapport à lui. « Appliquer » épingle tout le build dans les paliers ci-dessous.`) }}
            </p>
            <TalentBuildMap
              v-if="analyzerData.recommendedBuild"
              :recommended="analyzerData.recommendedBuild"
              :builds="analyzerData.topBuilds"
              :baseline="analyzerData.winrate"
              :habits="analyzerData.yourPicks"
              :hero-name="selectedHeroName"
              @apply="applyBuild"
            />
            <UiStateCard v-else state="empty" size="sm" :message="$tr(`Pas encore assez de parties pour dégager un build complet.`)" />
          </section>

          <!-- 2. Explorer palier par palier -->
          <section aria-labelledby="talents-tiers">
            <div class="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="talents-tiers" class="font-heading text-base font-medium">{{ $tr(`Palier par palier`) }}</h2>
              <p class="text-xs text-muted">
                {{ $tr(`Vert / rouge : au-dessus / en dessous de la moyenne (`) }}{{ formatPercent(analyzerData.winrate) }}{{ $tr(`). Clique un talent pour l'épingler : les paliers suivants se recalculent avec lui.`) }}
              </p>
            </div>
            <div class="-mx-1 overflow-x-auto px-1 pb-2">
              <div class="grid min-w-[1050px] grid-cols-7 gap-3">
                <div v-for="tier in TALENT_TIERS" :key="tier" class="flex min-w-0 flex-col gap-2">
                  <h3 class="font-mono text-[11px] uppercase tracking-wider text-muted">{{ $tr(`Palier`) }} {{ tier }}</h3>

                  <div v-if="pinnedOption(tier)" class="rounded-md border border-brand bg-brand/10 p-2.5">
                    <UiTalentLabel class="text-sm font-medium" wrap :talent-name="pinnedOption(tier)!.talentName" :hero-name="selectedHeroName" :size="28" show-alternatives />
                    <p class="mt-1 font-mono text-xs text-muted">
                      {{ formatPercent(pinnedOption(tier)!.winrate) }} {{ $tr(`win ·`) }} {{ pinnedOption(tier)!.picks }} {{ $tr(`parties`) }}
                    </p>
                    <UButton size="xs" color="neutral" variant="soft" icon="i-heroicons-lock-open" class="mt-2" @click="unpinTier(tier)">
                      {{ $tr(`Désépingler`) }}
                    </UButton>
                  </div>

                  <p v-else-if="(tierData(tier)?.options.length ?? 0) === 0" class="text-xs text-muted">{{ $tr(`Aucune donnée.`) }}</p>

                  <ul v-else class="space-y-2">
                    <li
                      v-for="option in tierData(tier)!.options"
                      :key="option.talentId"
                      class="group rounded-md border border-border bg-surface transition-colors hover:border-brand/60"
                      :class="option.reliable ? '' : 'opacity-60'"
                    >
                      <div class="px-2 pt-2">
                        <UiTalentLabel class="text-xs font-medium leading-tight" wrap :talent-name="option.talentName" :hero-name="selectedHeroName" :size="26" />
                      </div>
                      <button
                        type="button"
                        class="block w-full rounded-b-md px-2 pb-2 pt-1.5 text-left"
                        :aria-label="$tr(`Épingler {v} au palier {tier}`, { v: formatTalentName(option.talentName, selectedHeroName, talentLang), tier })"
                        @click="togglePin(tier, option.talentId, option.talentName)"
                      >
                        <UiWinrateBar :winrate="option.winrate" :marker="option.wilsonLowerBound" :games="option.picks" :baseline="analyzerData.winrate" size="sm" />
                        <span class="mt-1 flex items-center justify-between font-mono text-[11px] text-muted">
                          <span :class="TONE_TEXT_CLASS[sampledWinrateTone(option.winrate, option.picks, analyzerData.winrate)]">{{ formatPercent(option.winrate) }} {{ $tr(`win`) }}</span>
                          <span>{{ formatPercent(option.pickRate) }} · {{ option.picks }}</span>
                        </span>
                        <span
                          v-if="option.winrateAllMaps !== undefined && mapId"
                          class="mt-1 flex items-center justify-between font-mono text-[10px] text-muted"
                          :title="$tr(`Même talent sur toutes les cartes : {v} sur {picksAllMaps} parties. ▲/▼ = écart en points sur cette carte.`, { v: formatPercent(option.winrateAllMaps), picksAllMaps: option.picksAllMaps ?? 0 })"
                        >
                          <span>{{ $tr(`partout`) }} {{ formatPercent(option.winrateAllMaps) }}</span>
                          <span
                            v-if="option.picks >= MIN_GAMES_FOR_WINRATE_TONE && Math.abs(option.winrate - option.winrateAllMaps) >= MAP_EFFECT_POINTS"
                            :class="option.winrate > option.winrateAllMaps ? 'text-success' : 'text-danger'"
                          >
                            {{ option.winrate > option.winrateAllMaps ? "▲" : "▼" }}{{ Math.abs(Math.round((option.winrate - option.winrateAllMaps) * 100)) }}
                          </span>
                        </span>
                        <span class="mt-1 flex items-center justify-between text-[10px]">
                          <span v-if="!option.reliable" class="text-accent">{{ $tr(`peu de parties`) }}</span>
                          <span v-else />
                          <span class="flex items-center gap-1 text-muted opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                            <UIcon name="i-heroicons-lock-closed" class="h-3 w-3" />{{ $tr(`Épingler`) }}
                          </span>
                        </span>
                      </button>
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </section>
        </template>
      </template>
    </template>
  </div>
</template>
