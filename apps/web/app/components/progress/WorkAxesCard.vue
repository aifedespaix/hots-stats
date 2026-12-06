<script setup lang="ts">
const tr = useT();
import { PROGRESSION_MIN_MATCHES, type DriverMetric } from "@hots-stats/shared-types";
import { selectWorkAxes } from "~/composables/useProgression";
import { formatDriverMetric } from "~/utils/driverDisplay";

const props = withDefaults(
  defineProps<{
    drivers?: DriverMetric[];
    matches?: number;
    insufficientSample?: boolean;
    loading?: boolean;
    error?: boolean;
    /** Forwarded to `UiPanel`: false lets the panel grow with the page instead of scrolling on its own. */
    scrollable?: boolean;
  }>(),
  { drivers: () => [], matches: 0, insufficientSample: true, loading: false, error: false, scrollable: true },
);

const axes = computed(() => selectWorkAxes(props.drivers));

/** One actionable imperative per driver key; fallback covers any future metric. */
const DRILLS: Record<string, string> = {
  earlyDeaths: tr("Concentre-toi sur les 5 premières minutes : une mort précoce offre le premier objectif à l'adversaire."),
  deathsPer10Min: tr("Réduis le nombre de morts par tranche de 10 minutes : chaque mort coûte du temps de jeu."),
  firstDeath: tr("Évite la toute première mort de la partie : elle ouvre souvent le premier objectif."),
  outnumberedDeaths: tr("Vérifie le compteur d'équipe avant d'engager : les morts en sous-nombre se paient cher."),
  xpPerMinute: tr("Reste sur la ligne de front pour capter l'XP : les vagues manquées se rattrapent mal."),
  heroDamagePerMinute: tr("Augmente ton temps de contact utile : les dégâts par minute suivent le temps passé à portée."),
  killParticipation: tr("Rejoins les combats d'équipe plus tôt : ta participation monte avec ta présence."),
  timeDeadShare: tr("Estimation basée sur un temps de réapparition fixe — priorise la survie."),
  avgHeroLevelAt10Min: tr("Vise un niveau plus haut à 10 minutes : soigne ton clear de vagues et tes rotations."),
};

function drillFor(key: string): string {
  return DRILLS[key] ?? tr("Regarde ce chiffre de plus près : c'est lui qui sépare le plus tes victoires de tes défaites.");
}

</script>

<template>
  <UiPanel :title="$tr(`Tes 3 axes de travail`)" :count="axes.length" :scrollable="scrollable">
    <UiStateCard v-if="loading" state="loading" size="sm" />
    <UiStateCard v-else-if="error" state="error" size="sm" :message="$tr(`Impossible de charger les axes de travail.`)" />
    <UiStateCard
      v-else-if="insufficientSample || axes.length === 0"
      state="empty"
      size="sm"
      :message="
        matches === 0
          ? $tr(`Aucune partie analysée pour cette période.`)
          : 'Seulement ' +
            matches +
            $tr(` partie(s) analysée(s) — au moins `) +
            PROGRESSION_MIN_MATCHES +
            $tr(` sont nécessaires pour dégager un axe fiable.`)
      "
    />
    <div v-else class="grid grid-cols-1 gap-3 lg:grid-cols-3">
      <article
        v-for="axis in axes"
        :key="axis.key"
        class="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-background p-3 sm:p-4"
      >
        <div>
          <p class="font-heading text-sm font-semibold">{{ axis.label }}</p>
          <p class="mt-0.5 text-xs text-muted">
            {{ axis.betterWhen === "lower" ? "Plus bas = mieux" : "Plus haut = mieux" }}
          </p>
        </div>

        <dl class="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <dt class="text-muted">{{ $tr(`En victoire`) }}</dt>
          <dd class="text-right font-mono">{{ formatDriverMetric(axis.key, axis.meanInWins) }}</dd>
          <dt class="text-muted">{{ $tr(`En défaite`) }}</dt>
          <dd class="text-right font-mono">{{ formatDriverMetric(axis.key, axis.meanInLosses) }}</dd>
        </dl>

        <p class="text-xs text-muted">
          n = {{ axis.winsSample }} {{ $tr(`victoire(s) /`) }} {{ axis.lossesSample }} {{ $tr(`défaite(s)`) }}
        </p>

        <p class="text-sm">{{ drillFor(axis.key) }}</p>

        <UiArrowLink to="/matches" class="mt-auto">{{ $tr(`Voir mes parties`) }}</UiArrowLink>
      </article>
    </div>
  </UiPanel>
</template>
