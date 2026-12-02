<script setup lang="ts">
import { formatDate } from "~/composables/useFormat";
import {
  type FleetOverview,
  type ReleaseComparison,
  defaultComparisonPair,
  formatExposure,
  formatRate,
} from "~/utils/daemonReleases";

definePageMeta({ middleware: "admin" });

useSeoMeta({ title: "Releases du daemon", robots: "noindex, nofollow" });

const config = useRuntimeConfig();
const toast = useToast();

// What-if: how many installs a given MIN_DAEMON_VERSION would refuse (server-side, from the
// installed base). Empty = the API's current minimum.
const minDaemonVersion = ref("");
const appliedMin = ref("");
const overviewQuery = computed(() => (appliedMin.value ? { minDaemonVersion: appliedMin.value } : {}));

const { data: overview, pending, refresh } = await useApiFetch<FleetOverview>("/admin/releases", {
  query: overviewQuery,
  withGameMode: false,
  withAccounts: false,
});

// Release gate: the same comparison promote-daemon.yml reads from /_internal/releases/compare.
const betaVersion = ref("");
const stableVersion = ref("");
watch(
  overview,
  (value) => {
    const pair = defaultComparisonPair(value);
    if (!betaVersion.value && pair.beta) betaVersion.value = pair.beta;
    if (!stableVersion.value && pair.stable) stableVersion.value = pair.stable;
  },
  { immediate: true },
);
const comparison = ref<ReleaseComparison | null>(null);
const comparing = ref(false);

async function compare() {
  comparing.value = true;
  try {
    comparison.value = await $fetch<ReleaseComparison>("/admin/releases/compare", {
      baseURL: config.public.apiBase,
      credentials: "include",
      query: { beta: betaVersion.value, stable: stableVersion.value },
    });
  } catch {
    comparison.value = null;
    toast.add({ title: "Comparaison impossible (versions valides ?)", color: "error" });
  } finally {
    comparing.value = false;
  }
}

// Retraction: step 1 of the "Retrait d'une bêta" procedure (CLAUDE.md); step 2 is the
// retract-daemon.yml workflow (pulls the release from the GitHub feed).
const retractVersion = ref("");
const retractReason = ref("");
const retracting = ref(false);

async function retract() {
  retracting.value = true;
  try {
    await $fetch("/admin/releases/retractions", {
      method: "POST",
      baseURL: config.public.apiBase,
      credentials: "include",
      body: { daemonVersion: retractVersion.value, reason: retractReason.value },
    });
    toast.add({
      title: `v${retractVersion.value.replace(/^v/, "")} retirée`,
      description: "Lancez maintenant le workflow « Retract Daemon » pour la sortir du flux GitHub.",
      color: "success",
    });
    retractVersion.value = "";
    retractReason.value = "";
    await refresh();
  } catch {
    toast.add({ title: "Retrait impossible (version et motif requis)", color: "error" });
  } finally {
    retracting.value = false;
  }
}

async function cancelRetraction(version: string) {
  try {
    await $fetch(`/admin/releases/retractions/${encodeURIComponent(version)}`, {
      method: "DELETE",
      baseURL: config.public.apiBase,
      credentials: "include",
    });
    await refresh();
  } catch {
    toast.add({ title: "Annulation impossible", color: "error" });
  }
}

const channelColor = (channel: string) => (channel === "beta" ? "warning" : channel === "stable" ? "success" : "neutral");
</script>

<template>
  <div class="space-y-8">
    <div>
      <h1 class="font-heading text-2xl font-semibold">Releases du daemon</h1>
      <p class="mt-1 max-w-2xl text-sm text-muted">
        Parc installé (version et canal vus par jeton, en-têtes <code>X-Daemon-Version</code> /
        <code>X-Daemon-Channel</code>), comparaison bêta / stable du gate de promotion, et retraits.
      </p>
    </div>

    <section class="space-y-3">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 class="font-heading text-lg font-semibold">Adoption</h2>
          <p class="mt-1 text-sm text-muted">
            {{ overview?.activeInstalls ?? 0 }} installation(s) active(s), {{ overview?.activePlayers ?? 0 }} joueur(s),
            sur les {{ overview?.activeWindowDays ?? 14 }} derniers jours.
          </p>
        </div>
        <UButton variant="ghost" icon="i-heroicons-arrow-path" :loading="pending" @click="refresh()">Rafraîchir</UButton>
      </div>
      <p
        v-if="(overview?.versions.length ?? 0) === 0"
        class="rounded-lg border border-border bg-surface px-4 py-6 text-center text-muted"
      >
        Aucun daemon actif.
      </p>
      <table v-else class="w-full overflow-hidden rounded-lg border border-border bg-surface text-sm">
        <thead class="text-left text-xs text-muted">
          <tr>
            <th class="px-3 py-2">Daemon</th>
            <th class="px-3 py-2">Canal</th>
            <th class="px-3 py-2 text-right">Installations</th>
            <th class="px-3 py-2 text-right">Joueurs</th>
            <th class="px-3 py-2">Vu en dernier</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in overview?.versions ?? []"
            :key="`${row.daemonVersion}|${row.channel}`"
            class="border-t border-border"
          >
            <td class="px-3 py-2 font-mono">{{ row.daemonVersion }}</td>
            <td class="px-3 py-2">
              <UBadge variant="subtle" :color="channelColor(row.channel)">{{ row.channel }}</UBadge>
            </td>
            <td class="px-3 py-2 text-right font-mono">{{ row.installs }}</td>
            <td class="px-3 py-2 text-right font-mono">{{ row.players }}</td>
            <td class="px-3 py-2 text-xs text-muted">{{ formatDate(row.lastSeenAt) }}</td>
          </tr>
        </tbody>
      </table>

      <div class="rounded-lg border border-border bg-surface p-4">
        <div class="flex flex-wrap items-end gap-3">
          <UFormField label="MIN_DAEMON_VERSION hypothétique" class="w-64">
            <UInput v-model="minDaemonVersion" :placeholder="overview?.currentMinDaemonVersion ?? '1.0.0'" />
          </UFormField>
          <UButton variant="soft" @click="appliedMin = minDaemonVersion.trim()">Simuler</UButton>
        </div>
        <p v-if="overview" class="mt-3 text-sm">
          Avec <code>MIN_DAEMON_VERSION = {{ overview.blocked.minDaemonVersion }}</code>
          <span v-if="overview.blocked.minDaemonVersion === overview.currentMinDaemonVersion" class="text-muted">
            (valeur actuelle)
          </span>
          : <strong>{{ overview.blocked.installs }}</strong> installation(s) bloquée(s),
          <strong>{{ overview.blocked.players }}</strong> joueur(s) touché(s), dont
          <strong>{{ overview.blocked.playersFullyBlocked }}</strong> sans aucune installation à jour.
        </p>
      </div>

      <div class="rounded-lg border border-border bg-surface p-4 text-sm">
        <h3 class="font-semibold">426 servis (daemon trop ancien)</h3>
        <p class="mt-1">
          <strong>{{ overview?.outdatedResponses.last24h ?? 0 }}</strong> sur 24 h
          ({{ overview?.outdatedResponses.previous24h ?? 0 }} les 24 h précédentes),
          {{ overview?.outdatedResponses.last7d ?? 0 }} sur 7 jours.
        </p>
        <ul v-if="overview?.outdatedResponses.byVersion.length" class="mt-2 space-y-1 text-xs text-muted">
          <li v-for="row in overview.outdatedResponses.byVersion" :key="row.daemonVersion">
            <span class="font-mono">v{{ row.daemonVersion }}</span> : {{ row.count }} (dernier {{ formatDate(row.lastHour) }})
          </li>
        </ul>
      </div>
    </section>

    <section class="space-y-3">
      <div>
        <h2 class="font-heading text-lg font-semibold">Promotion d'une bêta</h2>
        <p class="mt-1 max-w-2xl text-sm text-muted">
          Même verdict que le gate de <code>promote-daemon.yml</code> : exposition, joueurs bêta, erreurs par joueur
          actif sur la même fenêtre, nouvelles signatures d'erreur.
          <template v-if="overview?.betas.length">
            Bêta(s) en cours :
            <span v-for="(beta, i) in overview.betas" :key="beta.daemonVersion">
              <span class="font-mono">v{{ beta.daemonVersion }}</span> ({{ beta.players }} joueur(s), depuis
              {{ formatDate(beta.firstSeenAt) }}){{ i < overview.betas.length - 1 ? ", " : "." }}
            </span>
          </template>
        </p>
      </div>
      <div class="flex flex-wrap items-end gap-3">
        <UFormField label="Bêta" class="w-40"><UInput v-model="betaVersion" placeholder="1.0.75" /></UFormField>
        <UFormField label="Stable précédente" class="w-40">
          <UInput v-model="stableVersion" placeholder="1.0.74" />
        </UFormField>
        <UButton :loading="comparing" :disabled="!betaVersion || !stableVersion" @click="compare()">Comparer</UButton>
      </div>

      <div v-if="comparison" class="space-y-3 rounded-lg border border-border bg-surface p-4 text-sm">
        <UAlert
          :color="comparison.verdict.promotable ? 'success' : 'error'"
          variant="subtle"
          :title="comparison.verdict.promotable ? 'Promouvable' : 'Non promouvable'"
          :description="comparison.verdict.failures.map((f) => f.message).join(' · ') || undefined"
        />
        <ul v-if="comparison.verdict.warnings.length" class="text-xs text-muted">
          <li v-for="warning in comparison.verdict.warnings" :key="warning">⚠️ {{ warning }}</li>
        </ul>
        <table class="w-full text-sm">
          <thead class="text-left text-xs text-muted">
            <tr>
              <th class="py-1" />
              <th class="py-1 text-right">v{{ comparison.beta.daemonVersion }} (bêta)</th>
              <th class="py-1 text-right">v{{ comparison.stable.daemonVersion }} (stable)</th>
            </tr>
          </thead>
          <tbody class="font-mono">
            <tr>
              <td class="py-1 font-sans">Joueurs actifs sur la fenêtre</td>
              <td class="py-1 text-right">{{ comparison.beta.activePlayers }}</td>
              <td class="py-1 text-right">{{ comparison.stable.activePlayers }}</td>
            </tr>
            <tr>
              <td class="py-1 font-sans">Occurrences d'erreurs</td>
              <td class="py-1 text-right">{{ comparison.beta.occurrences }}</td>
              <td class="py-1 text-right">{{ comparison.stable.occurrences }}</td>
            </tr>
            <tr>
              <td class="py-1 font-sans">Occurrences / joueur actif</td>
              <td class="py-1 text-right">{{ formatRate(comparison.beta.occurrencesPerActivePlayer) }}</td>
              <td class="py-1 text-right">{{ formatRate(comparison.stable.occurrencesPerActivePlayer) }}</td>
            </tr>
          </tbody>
        </table>
        <p class="text-xs text-muted">
          Exposition {{ formatExposure(comparison.beta.exposureHours) }}, {{ comparison.beta.players }} joueur(s) bêta
          ({{ comparison.beta.betaChannelPlayers }} sur le canal bêta), fenêtre depuis
          {{ formatDate(comparison.window.from) }}.
        </p>
        <div v-if="comparison.newSignatures.length">
          <h3 class="font-semibold">Nouvelles signatures d'erreur ({{ comparison.newSignatures.length }})</h3>
          <ul class="mt-1 space-y-1">
            <li v-for="signature in comparison.newSignatures" :key="signature.signature" class="font-mono text-xs">
              [{{ signature.errorType }}] {{ signature.errorMessage }} — {{ signature.occurrences }}×,
              {{ signature.affectedPlayers }} joueur(s)
            </li>
          </ul>
        </div>
      </div>
    </section>

    <section class="space-y-3">
      <div>
        <h2 class="font-heading text-lg font-semibold">Retraits</h2>
        <p class="mt-1 max-w-2xl text-sm text-muted">
          Retirer une bêta mauvaise : les daemons qui la font tourner reviennent à la dernière stable (rétrogradation
          Velopack) à leur prochain contact avec l'API, et aucun daemon ne l'installe plus. Ensuite, lancer le workflow
          <code>Retract Daemon</code> pour la sortir du flux GitHub.
        </p>
      </div>
      <div class="flex flex-wrap items-end gap-3">
        <UFormField label="Version" class="w-40"><UInput v-model="retractVersion" placeholder="1.0.75" /></UFormField>
        <UFormField label="Motif" class="min-w-64 flex-1">
          <UInput v-model="retractReason" placeholder="crash au démarrage, stats fausses…" />
        </UFormField>
        <UButton
          color="error"
          variant="soft"
          :loading="retracting"
          :disabled="!retractVersion || retractReason.trim().length < 3"
          @click="retract()"
        >
          Retirer
        </UButton>
      </div>
      <p v-if="(overview?.retractions.length ?? 0) === 0" class="text-sm text-muted">Aucune version retirée.</p>
      <ul v-else class="space-y-2">
        <li
          v-for="row in overview?.retractions ?? []"
          :key="row.daemonVersion"
          class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-surface px-4 py-2 text-sm"
        >
          <span>
            <span class="font-mono">v{{ row.daemonVersion }}</span> — {{ row.reason }}
            <span class="text-xs text-muted">({{ formatDate(row.retractedAt) }})</span>
          </span>
          <UButton size="xs" variant="ghost" @click="cancelRetraction(row.daemonVersion)">Annuler le retrait</UButton>
        </li>
      </ul>
    </section>
  </div>
</template>
