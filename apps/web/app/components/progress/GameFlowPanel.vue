<script setup lang="ts">
const tr = useT();
import {
  COMEBACK_LEVEL_GAP,
  LATE_GAME_SECONDS,
  PRE_OBJECTIVE_WINDOW_SECONDS,
  type DeathTimingMetric,
  type GameFlowResponse,
  type LevelLeadBucket,
  type WinSample,
} from "@hots-stats/shared-types";

/**
 * "Le déroulé de tes parties": how the shape of a game (level lead at 10/20
 * min, first objective, first fort, length, when you die) relates to winning
 * it -- GET /stats/game-flow. Every winrate shows its sample and stays
 * uncoloured below MIN_GAMES_FOR_WINRATE_TONE (see utils/tone.ts).
 */
const props = withDefaults(
  defineProps<{
    flow?: GameFlowResponse | null;
    loading?: boolean;
    error?: boolean;
    scrollable?: boolean;
  }>(),
  { flow: null, loading: false, error: false, scrollable: true },
);

const LEVEL_LABELS: Record<LevelLeadBucket, string> = {
  ahead: "Devant",
  even: tr("À égalité"),
  behind: tr("Derrière"),
};
const LEVEL_ORDER: LevelLeadBucket[] = ["ahead", "even", "behind"];

function rate(sample: WinSample): number | null {
  return sample.games > 0 ? sample.wins / sample.games : null;
}

function games(n: number): string {
  return n > 1 ? tr("{n} parties", { n }) : tr("{n} partie", { n });
}

function minutes(seconds: number): number {
  return Math.round(seconds / 60);
}

function durationLabel(min: number, max: number | null): string {
  if (min === 0 && max !== null) return `< ${minutes(max)} min`;
  if (max === null) return `≥ ${minutes(min)} min`;
  return `${minutes(min)}–${minutes(max)} min`;
}

function deathRows(metric: DeathTimingMetric) {
  return [
    { label: tr("En victoire"), value: metric.perGameInWins, sample: metric.winsSample },
    { label: tr("En défaite"), value: metric.perGameInLosses, sample: metric.lossesSample },
  ];
}

const isEmpty = computed(() => (props.flow?.matches ?? 0) === 0);
</script>

<template>
  <UiPanel :title="$tr(`Le déroulé de tes parties`)" :count="flow?.matches" :scrollable="scrollable">
    <UiStateCard v-if="loading && !flow" state="loading" size="sm" />
    <UiStateCard v-else-if="error" state="error" size="sm" :message="$tr(`Impossible de charger le déroulé de tes parties.`)" />
    <UiStateCard v-else-if="!flow || isEmpty" state="empty" size="sm" :message="$tr(`Aucune partie analysée pour cette période.`)" />

    <div v-else class="space-y-6">
      <p class="text-sm text-muted">
        {{ $tr(`Ce qui se passe dans tes parties et ce que ça change à ton taux de victoire. Les winrates restent en gris tant qu'ils reposent sur moins de 5 parties.`) }}
      </p>

      <!-- Level lead -->
      <section>
        <h3 class="mb-2 text-sm font-medium">{{ $tr(`Écart de niveau d'équipe`) }}</h3>
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div v-for="checkpoint in flow.levelLead.checkpoints" :key="checkpoint.atSeconds" class="rounded-lg border border-border p-3">
            <p class="text-xs uppercase tracking-wide text-muted">À {{ minutes(checkpoint.atSeconds) }} {{ $tr(`min`) }}</p>
            <dl class="mt-2 grid grid-cols-3 gap-2">
              <div v-for="bucket in LEVEL_ORDER" :key="bucket">
                <dt class="text-xs text-muted">{{ LEVEL_LABELS[bucket] }}</dt>
                <dd
                  class="font-mono text-xl tabular-nums"
                  :class="TONE_TEXT_CLASS[sampledWinrateTone(rate(checkpoint.buckets[bucket]), checkpoint.buckets[bucket].games)]"
                >
                  {{ rate(checkpoint.buckets[bucket]) === null ? "—" : formatPercent(rate(checkpoint.buckets[bucket])!) }}
                </dd>
                <dd class="text-xs text-muted">{{ games(checkpoint.buckets[bucket].games) }}</dd>
              </div>
            </dl>
          </div>
        </div>
        <dl class="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div class="rounded-lg border border-border p-3">
            <dt class="text-xs text-muted">{{ $tr(`Comebacks après`) }} {{ COMEBACK_LEVEL_GAP }} {{ $tr(`niveaux de retard`) }}</dt>
            <dd class="mt-1 font-mono text-xl tabular-nums">
              {{ flow.levelLead.comebacks.wins }}<span class="text-sm text-muted"> / {{ flow.levelLead.comebacks.games }}</span>
            </dd>
          </div>
          <div class="rounded-lg border border-border p-3">
            <dt class="text-xs text-muted">{{ $tr(`Avances de`) }} {{ COMEBACK_LEVEL_GAP }} {{ $tr(`niveaux converties en victoire`) }}</dt>
            <dd class="mt-1 font-mono text-xl tabular-nums">
              {{ flow.levelLead.leads.wins }}<span class="text-sm text-muted"> / {{ flow.levelLead.leads.games }}</span>
            </dd>
          </div>
        </dl>
      </section>

      <!-- First objective / first fort -->
      <section class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div
          v-for="block in [
            { title: 'Premier objectif majeur', split: flow.firstObjective, yours: 'Pris par ton équipe', theirs: 'Pris par l’adversaire' },
            { title: 'Premier fort détruit', split: flow.firstFort, yours: 'Par ton équipe', theirs: 'Par l’adversaire' },
          ]"
          :key="block.title"
          class="rounded-lg border border-border p-3"
        >
          <h3 class="text-sm font-medium">{{ block.title }}</h3>
          <dl class="mt-2 grid grid-cols-2 gap-2">
            <div v-for="side in [{ label: block.yours, sample: block.split.yours }, { label: block.theirs, sample: block.split.theirs }]" :key="side.label">
              <dt class="text-xs text-muted">{{ side.label }}</dt>
              <dd class="font-mono text-xl tabular-nums" :class="TONE_TEXT_CLASS[sampledWinrateTone(rate(side.sample), side.sample.games)]">
                {{ rate(side.sample) === null ? "—" : formatPercent(rate(side.sample)!) }}
              </dd>
              <dd class="text-xs text-muted">{{ games(side.sample.games) }}</dd>
            </div>
          </dl>
        </div>
      </section>

      <!-- Duration -->
      <section>
        <h3 class="mb-2 text-sm font-medium">{{ $tr(`Winrate selon la durée de la partie`) }}</h3>
        <ul class="space-y-2">
          <li v-for="bucket in flow.duration" :key="bucket.minSeconds" class="grid grid-cols-[6rem_1fr_4rem_5.5rem] items-center gap-3 text-sm">
            <span class="text-muted">{{ durationLabel(bucket.minSeconds, bucket.maxSeconds) }}</span>
            <UiWinrateBar v-if="rate(bucket.sample) !== null" :winrate="rate(bucket.sample)!" :games="bucket.sample.games" size="sm" />
            <span v-else />
            <span
              class="text-right font-mono tabular-nums"
              :class="TONE_TEXT_CLASS[sampledWinrateTone(rate(bucket.sample), bucket.sample.games)]"
            >
              {{ rate(bucket.sample) === null ? "—" : formatPercent(rate(bucket.sample)!) }}
            </span>
            <span class="text-right text-xs text-muted">{{ games(bucket.sample.games) }}</span>
          </li>
        </ul>
      </section>

      <!-- Costly deaths -->
      <section class="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div
          v-for="block in [
            { title: `Tes morts après ${minutes(LATE_GAME_SECONDS)} min`, hint: 'Les timers de réapparition sont longs : une mort tardive ouvre souvent la partie.', metric: flow.lateDeaths },
            { title: `Tes morts dans les ${PRE_OBJECTIVE_WINDOW_SECONDS} s avant un objectif`, hint: 'Mourir juste avant un objectif, c’est jouer l’objectif à 4.', metric: flow.preObjectiveDeaths },
          ]"
          :key="block.title"
          class="rounded-lg border border-border p-3"
        >
          <h3 class="text-sm font-medium">{{ block.title }}</h3>
          <p class="mt-0.5 text-xs text-muted">{{ block.hint }}</p>
          <dl class="mt-2 grid grid-cols-2 gap-2">
            <div v-for="row in deathRows(block.metric)" :key="row.label">
              <dt class="text-xs text-muted">{{ row.label }}</dt>
              <dd class="font-mono text-xl tabular-nums">{{ row.sample > 0 ? row.value.toFixed(2) : "—" }}</dd>
              <dd class="text-xs text-muted">{{ $tr(`par partie ·`) }} {{ games(row.sample) }}</dd>
            </div>
          </dl>
        </div>
      </section>
    </div>
  </UiPanel>
</template>
