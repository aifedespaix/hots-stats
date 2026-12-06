<script setup lang="ts">
const tr = useT();
import type { TalentAnalyzerBuild, TalentAnalyzerHabit, TalentAnalyzerRecommendedBuild } from "@hots-stats/shared-types";
import type { BuildPick } from "~/utils/buildVariants";
import type { Tone } from "~/utils/tone";

/**
 * "Carte des builds": the recommended build (chosen tier by tier by the API:
 * at each tier the best talent among the games that took the earlier ones)
 * in full, then each ranked complete build as a row of its differences only
 * -- "·" where it keeps the recommended talent. Winrates are compared with
 * the hero's own winrate under the same filters (`baseline`), not with 50%.
 */
const props = withDefaults(
  defineProps<{
    recommended: TalentAnalyzerRecommendedBuild;
    builds: TalentAnalyzerBuild[];
    /** The analyzed games' winrate. */
    baseline: number;
    heroName: string;
    /** The player's own most-picked talent per tier, to compare with the recommendation. */
    habits?: TalentAnalyzerHabit[] | null;
    maxBuilds?: number;
    initialVariants?: number;
  }>(),
  { maxBuilds: 8, initialVariants: 3, habits: null },
);
const emit = defineEmits<{ apply: [build: { picks: BuildPick[] }] }>();

const view = computed(() => buildVariants(props.recommended.picks, props.builds.slice(0, props.maxBuilds), props.baseline));
/** The recommended build's per-tier numbers, aligned with `view.tiers`. */
const steps = computed(() => view.value.tiers.map((tier) => props.recommended.picks.find((pick) => pick.tier === tier) ?? null));

/** The player's habit at each tier of `view.tiers` (null when they never picked there). */
const habitSteps = computed(() => view.value.tiers.map((tier) => props.habits?.find((habit) => habit.tier === tier) ?? null));
const habitMatches = computed(
  () => habitSteps.value.filter((habit, index) => habit && habit.talentId === view.value.referencePicks[index]?.talentId).length,
);
const habitTiers = computed(() => habitSteps.value.filter(Boolean).length);

const showAll = ref(false);
watch(
  () => props.builds,
  () => {
    showAll.value = false;
  },
);

const hiddenCount = computed(() => Math.max(0, view.value.variants.length - props.initialVariants));
const shownVariants = computed(() => (showAll.value ? view.value.variants : view.value.variants.slice(0, props.initialVariants)));
const maxGames = computed(() => Math.max(1, ...view.value.variants.map((v) => v.build.gamesPlayed)));

function picksOf(picks: readonly BuildPick[]) {
  return picks.map((pick) => ({ tier: pick.tier, talentId: pick.talentId }));
}

/** Neutral on a too-small sample: a 2-game 100% build is not "+38 pts". */
function deltaTone(delta: number, games: number): Tone {
  if (games < MIN_GAMES_FOR_WINRATE_TONE) return "default";
  const points = Math.round(delta * 100);
  if (points === 0) return "default";
  return points > 0 ? "success" : "danger";
}

function plural(n: number, word: string) {
  return `${n} ${tr(word)}${n > 1 ? "s" : ""}`;
}
</script>

<template>
  <div class="space-y-4">
    <!-- Build recommandé -->
    <section class="rounded-lg border border-brand/50 bg-brand/5 p-4" aria-labelledby="build-map-best">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div class="min-w-0 space-y-1">
          <h3 id="build-map-best" class="inline-block rounded-full bg-brand px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-background">
            {{ $tr(`Build recommandé`) }}
          </h3>
          <p class="text-xs text-muted">
            {{ $tr(`À chaque palier, le talent qui gagne le plus parmi les parties qui ont pris les talents précédents.`) }}
            <template v-if="recommended.exact">
              {{ $tr(`Joué tel quel :`) }}
              <span class="font-mono text-foreground">{{ plural(recommended.exact.gamesPlayed, $tr(`partie`)) }}</span>,
              <span class="font-mono" :class="TONE_TEXT_CLASS[sampledWinrateTone(recommended.exact.winrate, recommended.exact.gamesPlayed, baseline)]">
                {{ formatPercent(recommended.exact.winrate) }}</span>.
            </template>
            <template v-else>{{ $tr(`Jamais joué exactement tel quel dans ces parties.`) }}</template>
          </p>
          <p v-if="habitTiers > 0" class="text-xs">
            <span class="text-muted">{{ $tr(`Tes habitudes :`) }}</span>
            <span class="font-medium">{{ habitMatches }} {{ $tr(`palier`) }}{{ habitMatches > 1 ? "s" : "" }} {{ $tr(`sur`) }} {{ habitTiers }}</span>
            <span class="text-muted"> {{ $tr(`comme ce build.`) }}</span>
          </p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <TalentBuildCodeButton :hero-name="heroName" :picks="picksOf(recommended.picks)" :label="$tr(`Copier le code`)" size="sm" />
          <UButton size="sm" icon="i-heroicons-lock-closed" @click="emit('apply', { picks: recommended.picks })">{{ $tr(`Appliquer`) }}</UButton>
        </div>
      </div>
      <ol class="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        <li
          v-for="(pick, index) in view.referencePicks"
          :key="view.tiers[index]"
          class="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-surface p-2.5"
        >
          <span class="font-mono text-[11px] uppercase tracking-wider text-muted">{{ $tr(`Palier`) }} {{ view.tiers[index] }}</span>
          <template v-if="pick">
            <UiTalentLabel class="text-sm font-medium leading-tight" wrap :talent-name="pick.talentId" :hero-name="heroName" :size="32" />
            <span
              v-if="steps[index]"
              class="mt-auto font-mono text-[11px] text-muted"
              :title="steps[index]!.conditional
                ? $tr(`Winrate et parties parmi celles qui ont pris les talents précédents du build`)
                : $tr(`Trop peu de parties atteignent ce palier avec les talents précédents : chiffres sur toutes les parties`)"
            >
              <span :class="TONE_TEXT_CLASS[sampledWinrateTone(steps[index]!.winrate, steps[index]!.games, baseline)]">
                {{ formatPercent(steps[index]!.winrate) }}</span>
              · {{ steps[index]!.games }} p.<span v-if="!steps[index]!.conditional">*</span>
            </span>
          </template>
          <span v-else class="text-sm text-muted">--</span>
          <template v-if="habitSteps[index]">
            <span
              v-if="habitSteps[index]!.talentId === pick?.talentId"
              class="flex items-center gap-1 text-[11px] text-success"
              :title="$tr(`Tu le prends dans {v} de tes parties`, { v: formatPercent(habitSteps[index]!.share) })"
            >
              <UIcon name="i-heroicons-check" class="h-3 w-3" />{{ $tr(`ton choix (`) }}{{ formatPercent(habitSteps[index]!.share) }})
            </span>
            <span
              v-else
              class="flex flex-col gap-0.5 border-t border-border pt-1.5 text-[11px] text-muted"
              :title="$tr(`Ton choix le plus fréquent : {v} de tes parties, {v2} de victoires`, { v: formatPercent(habitSteps[index]!.share), v2: formatPercent(habitSteps[index]!.winrate) })"
            >
              <span>{{ $tr(`Toi, le plus souvent :`) }}</span>
              <UiTalentLabel class="font-medium text-foreground" wrap no-tooltip :talent-name="habitSteps[index]!.talentId" :hero-name="heroName" :size="16" />
              <span class="font-mono">{{ formatPercent(habitSteps[index]!.share) }} {{ $tr(`de tes parties`) }}</span>
            </span>
          </template>
        </li>
      </ol>
    </section>

    <!-- Variantes -->
    <section v-if="view.variants.length > 0" aria-labelledby="build-map-variants">
      <div class="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="build-map-variants" class="font-heading text-sm font-medium">{{ $tr(`Builds complets les mieux classés`) }}</h3>
        <p class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <span><span class="font-bold text-foreground/40">·</span> {{ $tr(`même talent que le build recommandé`) }}</span>
          <span>{{ $tr(`écart avec la moyenne du héros (`) }}{{ formatPercent(baseline) }})</span>
        </p>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full min-w-[820px] border-collapse text-sm">
          <thead>
            <tr class="text-[11px] uppercase tracking-wide text-muted">
              <th scope="col" class="px-2 py-2 text-left font-medium">{{ $tr(`Build`) }}</th>
              <th v-for="tier in view.tiers" :key="tier" scope="col" class="px-1 py-2 text-center font-mono font-medium">P{{ tier }}</th>
              <th scope="col" class="px-2 py-2 text-right font-medium">{{ $tr(`Victoires`) }}</th>
              <th scope="col" class="px-2 py-2 text-left font-medium">{{ $tr(`Parties`) }}</th>
              <th scope="col" class="px-2 py-2"><span class="sr-only">{{ $tr(`Actions`) }}</span></th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="variant in shownVariants"
              :key="variant.rank"
              class="border-t border-border transition-colors hover:bg-foreground/5"
              :class="variant.build.gamesPlayed < MIN_GAMES_FOR_WINRATE_TONE ? 'opacity-70' : ''"
            >
              <th scope="row" class="px-2 py-2 text-left font-mono font-medium text-muted">#{{ variant.rank }}</th>
              <td v-for="cell in variant.cells" :key="cell.tier" class="px-1 py-2 text-center align-middle">
                <span v-if="cell.kind === 'same'" class="text-lg font-bold text-foreground/30" :title="$tr(`Même talent que le build recommandé`)">·<span class="sr-only">{{ $tr(`identique`) }}</span></span>
                <span v-else-if="cell.kind === 'missing'" class="text-xs text-muted" :title="$tr(`Aucun talent à ce palier`)">--</span>
                <span v-else class="inline-flex max-w-32 rounded-md border border-border bg-surface px-1.5 py-1 text-left">
                  <UiTalentLabel class="text-xs font-medium leading-tight" wrap :talent-name="cell.pick.talentId" :hero-name="heroName" :size="22" />
                </span>
              </td>
              <td class="whitespace-nowrap px-2 py-2 text-right">
                <span class="block font-mono">{{ formatPercent(variant.build.winrate) }}</span>
                <span v-if="variant.build.gamesPlayed < MIN_GAMES_FOR_WINRATE_TONE" class="block text-[11px] text-accent">{{ $tr(`peu de parties`) }}</span>
                <span v-else class="block font-mono text-xs" :class="TONE_TEXT_CLASS[deltaTone(variant.winrateDelta, variant.build.gamesPlayed)]">
                  {{ deltaTone(variant.winrateDelta, variant.build.gamesPlayed) === "success" ? "▲" : deltaTone(variant.winrateDelta, variant.build.gamesPlayed) === "danger" ? "▼" : "" }}
                  {{ formatWinrateDelta(variant.winrateDelta) }}
                </span>
              </td>
              <td class="px-2 py-2">
                <div class="flex items-center gap-2">
                  <span class="h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-foreground/10">
                    <span class="block h-full rounded-full bg-brand" :style="{ width: `${(variant.build.gamesPlayed / maxGames) * 100}%` }" />
                  </span>
                  <span class="font-mono text-xs">{{ variant.build.gamesPlayed }}</span>
                </div>
              </td>
              <td class="whitespace-nowrap px-2 py-2 text-right">
                <TalentBuildCodeButton :hero-name="heroName" :picks="picksOf(variant.build.picks)" />
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-heroicons-lock-closed"
                  :aria-label="$tr(`Appliquer le build #{rank}`, { rank: variant.rank })"
                  :title="$tr(`Épingler tout le build #{rank}`, { rank: variant.rank })"
                  @click="emit('apply', variant.build)"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <UButton
        v-if="hiddenCount > 0"
        class="mt-2"
        size="sm"
        color="neutral"
        variant="outline"
        :icon="showAll ? 'i-heroicons-chevron-up' : 'i-heroicons-chevron-down'"
        @click="showAll = !showAll"
      >
        {{ showAll ? "Masquer" : hiddenCount > 1 ? $tr(`Voir les {hiddenCount} autres builds`, { hiddenCount }) : $tr(`Voir l'autre build`) }}
      </UButton>
    </section>
    <p v-else-if="builds.length === 0" class="text-xs text-muted">
      {{ $tr(`Aucun build complet (7 talents) joué au moins 2 fois avec ces filtres.`) }}
    </p>
  </div>
</template>
