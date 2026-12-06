<script setup lang="ts" generic="B extends RankedBuild">
import type { RankedBuild } from "~/utils/buildVariants";
import type { Tone } from "~/utils/tone";

/**
 * "Carte des builds": the best-ranked build (the API already sorts them by
 * Wilson lower bound) shown in full, then each other build as a row of its
 * differences only -- "·" where it keeps the recommended talent. Answers
 * "what do the alternatives actually change?" at a glance, which the old
 * superposed flow diagram couldn't.
 */
const props = withDefaults(defineProps<{ builds: B[]; heroName: string; maxBuilds?: number; initialVariants?: number }>(), {
  maxBuilds: 8,
  initialVariants: 3,
});
const emit = defineEmits<{ apply: [build: B] }>();

const view = computed(() => buildVariants(props.builds.slice(0, props.maxBuilds)));
const showAll = ref(false);
watch(
  () => props.builds,
  () => {
    showAll.value = false;
  },
);

const hiddenCount = computed(() => Math.max(0, (view.value?.variants.length ?? 0) - props.initialVariants));
const shownVariants = computed(() => {
  const variants = view.value?.variants ?? [];
  return showAll.value ? variants : variants.slice(0, props.initialVariants);
});
const maxGames = computed(() => Math.max(1, ...(view.value ? [view.value.best, ...view.value.variants.map((v) => v.build)] : []).map((b) => b.gamesPlayed)));

function picksOf(build: RankedBuild) {
  return build.picks.map((pick) => ({ tier: pick.tier, talentId: pick.talentId }));
}

function deltaTone(delta: number): Tone {
  const points = Math.round(delta * 100);
  if (points === 0) return "default";
  return points > 0 ? "success" : "danger";
}

function plural(n: number, word: string) {
  return `${n} ${word}${n > 1 ? "s" : ""}`;
}
</script>

<template>
  <div v-if="view" class="space-y-4">
    <!-- Build recommandé -->
    <section class="rounded-lg border border-brand/50 bg-brand/5 p-4" aria-labelledby="build-map-best">
      <div class="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 id="build-map-best" class="rounded-full bg-brand px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-background">
            Build recommandé
          </h3>
          <span class="font-mono text-xl" :class="TONE_TEXT_CLASS[sampledWinrateTone(view.best.winrate, view.best.gamesPlayed)]">
            {{ formatPercent(view.best.winrate) }}
          </span>
          <span class="text-sm text-muted">de victoires sur <span class="font-mono text-foreground">{{ plural(view.best.gamesPlayed, "partie") }}</span></span>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <TalentBuildCodeButton :hero-name="heroName" :picks="picksOf(view.best)" label="Copier le code" size="sm" />
          <UButton size="sm" icon="i-heroicons-lock-closed" @click="emit('apply', view.best)">Appliquer</UButton>
        </div>
      </div>
      <ol class="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
        <li
          v-for="(pick, index) in view.bestPicks"
          :key="view.tiers[index]"
          class="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-surface p-2.5"
        >
          <span class="font-mono text-[11px] uppercase tracking-wider text-muted">Palier {{ view.tiers[index] }}</span>
          <UiTalentLabel v-if="pick" class="text-sm font-medium leading-tight" wrap :talent-name="pick.talentId" :hero-name="heroName" :size="32" />
          <span v-else class="text-sm text-muted">--</span>
        </li>
      </ol>
    </section>

    <!-- Variantes -->
    <section v-if="view.variants.length > 0" aria-labelledby="build-map-variants">
      <div class="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h3 id="build-map-variants" class="font-heading text-sm font-medium">Variantes</h3>
        <p class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <span><span class="font-bold text-foreground/40">·</span> même talent que le build recommandé</span>
          <span>écart de winrate en points par rapport à lui</span>
        </p>
      </div>
      <div class="overflow-x-auto">
        <table class="w-full min-w-[820px] border-collapse text-sm">
          <thead>
            <tr class="text-[11px] uppercase tracking-wide text-muted">
              <th scope="col" class="px-2 py-2 text-left font-medium">Build</th>
              <th v-for="tier in view.tiers" :key="tier" scope="col" class="px-1 py-2 text-center font-mono font-medium">P{{ tier }}</th>
              <th scope="col" class="px-2 py-2 text-right font-medium">Victoires</th>
              <th scope="col" class="px-2 py-2 text-left font-medium">Parties</th>
              <th scope="col" class="px-2 py-2"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="variant in shownVariants" :key="variant.rank" class="border-t border-border transition-colors hover:bg-foreground/5">
              <th scope="row" class="px-2 py-2 text-left font-mono font-medium text-muted">#{{ variant.rank }}</th>
              <td v-for="cell in variant.cells" :key="cell.tier" class="px-1 py-2 text-center align-middle">
                <span v-if="cell.kind === 'same'" class="text-lg font-bold text-foreground/30" title="Même talent que le build recommandé">·<span class="sr-only">identique</span></span>
                <span v-else-if="cell.kind === 'missing'" class="text-xs text-muted" title="Aucun talent à ce palier">--</span>
                <span v-else class="inline-flex max-w-32 rounded-md border border-border bg-surface px-1.5 py-1 text-left">
                  <UiTalentLabel class="text-xs font-medium leading-tight" wrap :talent-name="cell.pick.talentId" :hero-name="heroName" :size="22" />
                </span>
              </td>
              <td class="whitespace-nowrap px-2 py-2 text-right">
                <span class="block font-mono">{{ formatPercent(variant.build.winrate) }}</span>
                <span class="block font-mono text-xs" :class="TONE_TEXT_CLASS[deltaTone(variant.winrateDelta)]">
                  {{ deltaTone(variant.winrateDelta) === "success" ? "▲" : deltaTone(variant.winrateDelta) === "danger" ? "▼" : "" }}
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
                <TalentBuildCodeButton :hero-name="heroName" :picks="picksOf(variant.build)" />
                <UButton
                  size="xs"
                  color="neutral"
                  variant="ghost"
                  icon="i-heroicons-lock-closed"
                  :aria-label="`Appliquer le build #${variant.rank}`"
                  :title="`Épingler tout le build #${variant.rank}`"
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
        {{ showAll ? "Masquer les variantes" : hiddenCount > 1 ? `Voir les ${hiddenCount} autres variantes` : "Voir l'autre variante" }}
      </UButton>
    </section>
  </div>
</template>
