<script setup lang="ts">
const tr = useT();
import type { PlayerDetailResponse } from "~/types/analytics";
import type { MatchListResponse } from "~/types/matches";

/**
 * The full player profile: the target's own real stats (when shared with a
 * friend), plus everything shared between them and the connected viewer.
 * Fetches its own data via `$fetch` (rather than `useApiFetch`) so it works
 * identically as a standalone page and mounted on demand inside a modal
 * (e.g. from the live draft).
 */
const props = defineProps<{ battletag: string }>();

const config = useRuntimeConfig();
const gameModeStore = useGameModeStore();
const { data: authData } = await useAuthUser();
// A shared BattleTag is "me" for every account that linked it, and the
// viewer's own smurf is "me" too -- hence a set, not one tag.
const myTags = computed(() =>
  myBattletagSet(authData.value?.user?.accounts, authData.value?.user?.battletag ?? null),
);
const isSelf = computed(() => isMine(props.battletag, myTags.value));

const {
  data,
  pending,
  errored,
  notFound,
  refresh: loadProfile,
} = useAsyncResource<PlayerDetailResponse>({
  fetcher: () =>
    $fetch<PlayerDetailResponse>(`/players/${encodeURIComponent(props.battletag)}`, {
      baseURL: config.public.apiBase,
      credentials: "include",
      query: { mode: gameModeStore.modeQueryParam },
    }),
  immediate: false,
});

const page = ref(1);
const pageSize = 20;
const {
  data: matchesData,
  pending: matchesPending,
  refresh: loadMatches,
} = useAsyncResource<MatchListResponse>({
  fetcher: () =>
    $fetch<MatchListResponse>("/matches", {
      baseURL: config.public.apiBase,
      credentials: "include",
      query: { opponentBattletag: props.battletag, page: page.value, pageSize, mode: gameModeStore.modeQueryParam },
    }),
  immediate: false,
});

watch(
  [() => props.battletag, () => gameModeStore.modeQueryParam],
  () => {
    page.value = 1;
    loadProfile();
    loadMatches();
  },
  { immediate: true },
);
watch(page, loadMatches);

const columns = [
  { key: "playedAt", label: "Date" },
  { key: "mapName", label: tr("Carte") },
  { key: "gameMode", label: "Mode" },
  { key: "heroName", label: tr("Ton héros") },
  { key: "result", label: tr("Résultat") },
];

const topHeroes = computed(() => data.value?.heroBreakdown ?? []);
const opponentTopHeroes = computed(() => data.value?.opponentHeroBreakdown ?? []);
const mapBreakdown = computed(() => data.value?.mapBreakdown ?? []);
const hasVsGames = computed(() => (data.value?.player.gamesAsOpponent ?? 0) > 0);
const ownStats = computed(() => data.value?.ownStats ?? null);

const sendingRequest = ref(false);
const requestError = ref("");

const annotationsStore = usePlayerAnnotationsStore();
const managementForm = reactive<{ isFdp: boolean; isPgm: boolean; rating: number | null; note: string }>({
  isFdp: false,
  isPgm: false,
  rating: null,
  note: "",
});
const managementLoaded = ref(false);
const savingManagement = ref(false);
const managementSaved = ref(false);

watch(
  () => props.battletag,
  async (battletag) => {
    managementLoaded.value = false;
    const [annotation] = await Promise.all([
      annotationsStore.fetchMine(battletag),
      annotationsStore.fetchMany([battletag]),
    ]);
    managementForm.isFdp = annotation.isFdp;
    managementForm.isPgm = annotation.isPgm;
    managementForm.rating = annotation.rating;
    managementForm.note = annotation.note;
    managementLoaded.value = true;
  },
  { immediate: true },
);

async function saveManagement() {
  savingManagement.value = true;
  managementSaved.value = false;
  try {
    await annotationsStore.save(props.battletag, { ...managementForm });
    managementSaved.value = true;
  } finally {
    savingManagement.value = false;
  }
}

async function addFriend() {
  if (!data.value?.player.accountUserId) return;
  sendingRequest.value = true;
  requestError.value = "";
  try {
    await $fetch("/friends/requests", {
      method: "POST",
      baseURL: config.public.apiBase,
      credentials: "include",
      body: { userId: data.value.player.accountUserId },
    });
    await loadProfile();
  } catch (err) {
    requestError.value = (err as { data?: { error?: string } })?.data?.error ?? tr("Erreur lors de l'envoi");
  } finally {
    sendingRequest.value = false;
  }
}

function goToMatch(row: Record<string, unknown>) {
  navigateTo(`/matches/${row.id}`);
}
</script>

<template>
  <UiStateCard v-if="pending" state="loading" size="sm" />

  <UiErrorState v-else-if="notFound" :status-code="404" :message="$tr(`Aucune partie en commun avec ce joueur.`)" />

  <div v-else-if="errored" class="space-y-3 rounded-lg border border-border bg-surface p-8 text-center text-muted">
    <p>{{ $tr(`Erreur lors du chargement des données de ce joueur. Réessaie dans un instant.`) }}</p>
    <UButton size="xs" variant="soft" icon="i-heroicons-arrow-path" @click="loadProfile">{{ $tr(`Réessayer`) }}</UButton>
  </div>

  <div v-else-if="data" class="space-y-8">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-3">
          <h1 class="break-all font-heading text-2xl font-semibold font-mono">{{ data.player.battletag }}</h1>
          <PlayersAnnotationBadges :battletag="data.player.battletag" />

          <PlayersFriendshipBadge
            :status="data.player.friendshipStatus"
            variant="pill"
            pending-incoming-label="T'a demandé en ami · répondre"
            add-label="Ajouter en ami"
            add-button-variant="solid"
            :can-add="Boolean(data.player.accountUserId)"
            :add-loading="sendingRequest"
            @add="addFriend"
          />
        </div>
        <p v-if="requestError" class="mt-2 text-sm text-danger">{{ requestError }}</p>
      </div>

      <UButton
        v-if="!isSelf"
        :to="`/face-a-face/${encodeURIComponent(data.player.battletag)}`"
        icon="i-lucide-swords"
      >
        {{ $tr(`Comparer nos stats`) }}
      </UButton>
    </div>

    <div v-if="ownStats" class="space-y-3">
      <h2 class="font-heading text-lg font-medium">{{ $tr(`Ses statistiques`) }}</h2>
      <StatsAccountSummaryStats :summary="ownStats.summary" />
      <div v-if="ownStats.topHeroes.length > 0">
        <h3 class="mb-2 text-sm font-medium text-muted">{{ $tr(`Ses héros les plus joués`) }}</h3>
        <UiTopHeroesTop3
          :heroes="ownStats.topHeroes.map((h) => ({ ...h, losses: h.gamesPlayed - h.wins }))"
        />
      </div>
    </div>
    <div v-else class="rounded-lg border border-dashed border-border bg-surface p-4 text-sm text-muted">
      {{ $tr(`Ajoute ce joueur en ami pour voir l'ensemble de ses statistiques (winrate, héros favoris, historique complet).`) }}
    </div>

    <div class="space-y-3 rounded-lg border border-border bg-surface p-4 sm:p-6">
      <h2 class="font-heading text-lg font-medium">{{ $tr(`Gestion`) }}</h2>
      <p class="text-xs text-muted">
        {{ $tr(`Ton marquage et ta note sont visibles par tes amis (et inversement) sur ce joueur.`) }}
      </p>
      <div class="flex flex-wrap gap-6">
        <UCheckbox v-model="managementForm.isFdp" :label="$tr(`Marquer comme FDP`)" />
        <UCheckbox v-model="managementForm.isPgm" :label="$tr(`Marquer comme sympa`)" />
      </div>
      <div>
        <label class="mb-1 block text-xs font-medium uppercase tracking-wide text-muted">{{ $tr(`Évaluation (1 à 5 étoiles)`) }}</label>
        <UiStarRating v-model="managementForm.rating" :readonly="false" size="h-5 w-5" />
      </div>
      <div>
        <label class="mb-1 block text-xs font-medium uppercase tracking-wide text-muted">{{ $tr(`Note`) }}</label>
        <UTextarea
          v-model="managementForm.note"
          :rows="4"
          :placeholder="$tr(`Notes libres sur ce joueur (comportement, contexte, etc.)`)"
        />
      </div>
      <div class="flex items-center gap-3">
        <UButton :disabled="!managementLoaded" :loading="savingManagement" @click="saveManagement">
          {{ $tr(`Enregistrer`) }}
        </UButton>
        <span v-if="managementSaved" class="text-xs text-success">{{ $tr(`Enregistré.`) }}</span>
      </div>
    </div>

    <div>
      <h2 class="mb-3 font-heading text-lg font-medium">{{ $tr(`Vos parties ensemble`) }}</h2>
      <div class="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <UiStatTile :label="$tr(`Parties ensemble`)" :value="String(data.player.gamesTogether)" />
        <UiStatTile
          :label="$tr(`En tant qu'alliés`)"
          :value="`${data.player.winsAsAlly} V / ${data.player.gamesAsAlly - data.player.winsAsAlly} D`"
          :sublabel="$tr(`{gamesAsAlly} parties`, { gamesAsAlly: data.player.gamesAsAlly })"
        />
        <UiStatTile
          :label="$tr(`En tant qu'adversaires`)"
          :value="`${data.player.winsAsOpponent} V / ${data.player.gamesAsOpponent - data.player.winsAsOpponent} D`"
          :sublabel="$tr(`{gamesAsOpponent} parties`, { gamesAsOpponent: data.player.gamesAsOpponent })"
        />
        <UiStatTile
          :label="$tr(`Victoires totales`)"
          :value="String(data.player.winsAsAlly + data.player.winsAsOpponent)"
          tone="success"
        />
      </div>
    </div>

    <div v-if="!hasVsGames" class="rounded-lg border border-border bg-surface p-4 text-sm text-muted">
      {{ $tr(`Aucune partie en tant qu'adversaire avec ce joueur — impossible de calculer une confrontation directe.`) }}
    </div>

    <template v-else>
      <div v-if="topHeroes.length > 0">
        <h2 class="mb-3 font-heading text-lg font-medium">{{ $tr(`Tes héros face à ce joueur`) }}</h2>
        <UiTopHeroesTop3 :heroes="topHeroes" />
      </div>

      <div v-if="opponentTopHeroes.length > 0">
        <h2 class="mb-3 font-heading text-lg font-medium">{{ $tr(`Ses héros face à toi`) }}</h2>
        <UiTopHeroesTop3 :heroes="opponentTopHeroes" />
      </div>

      <div v-if="mapBreakdown.length > 0">
        <h2 class="mb-3 font-heading text-lg font-medium">{{ $tr(`Cartes jouées contre lui`) }}</h2>
        <UiMapWinrateList :maps="mapBreakdown" />
      </div>
    </template>

    <div>
      <h2 class="mb-3 font-heading text-lg font-medium">{{ $tr(`Historique des parties partagées`) }}</h2>

      <UiDataTable
        :columns="columns"
        :rows="matchesData?.matches ?? []"
        clickable
        mobile-primary-key="mapName"
        mobile-secondary-key="playedAt"
        mobile-badge-key="result"
        @row-click="goToMatch"
      >
        <template #cell-playedAt="{ row }">{{ formatDate(row.playedAt as string) }}</template>
        <template #cell-gameMode="{ row }">{{ $tr(formatGameMode(row.gameMode as never)) }}</template>
        <template #cell-result="{ row }">
          <UiResultBadge :won="Boolean(row.winner)" />
        </template>
      </UiDataTable>

      <div class="mt-4 flex justify-center">
        <UPagination
          v-model:page="page"
          :items-per-page="pageSize"
          :total="matchesData?.total ?? 0"
          :disabled="matchesPending"
        />
      </div>
    </div>
  </div>
</template>
