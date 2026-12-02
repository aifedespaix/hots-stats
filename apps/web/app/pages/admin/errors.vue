<script setup lang="ts">
import { formatDate } from "~/composables/useFormat";

definePageMeta({ middleware: "admin" });

useSeoMeta({ title: "Erreurs daemon", robots: "noindex, nofollow" });

// Shape of GET /admin/errors (apps/api/src/routes/admin-errors.ts): open daemon errors
// aggregated by fingerprint across players.
interface DaemonErrorRow {
  key: string;
  errorType: string;
  baseBuild: number | null;
  errorMessage: string;
  errorLog: string | null;
  daemonVersion: string | null;
  parserVersion: string | null;
  heroprotocolVersion: string | null;
  occurrences: number;
  affectedUsers: number;
  firstOccurredAt: string;
  lastOccurredAt: string;
  ids: string[];
}

// Shape of GET /admin/errors/decoders (apps/api/src/services/decoder-provenance.service.ts):
// stored matches decoded through the daemon's protocol fallback, per (baseBuild, protocolBuild).
interface FallbackDecodedBuild {
  baseBuild: number;
  protocolBuild: number;
  matchCount: number;
  parserVersions: string[];
  firstPlayedAt: string;
  lastPlayedAt: string;
}

// Shape of GET /admin/errors/versions (apps/api/src/services/daemon-errors.service.ts's
// `getDaemonErrorVersionBreakdown`): errors per daemon release, newest first.
interface DaemonVersionRow {
  daemonVersion: string;
  fingerprints: number;
  openFingerprints: number;
  newFingerprints: number;
  occurrences: number;
  affectedUsers: number;
  firstOccurredAt: string;
  lastOccurredAt: string;
}

const config = useRuntimeConfig();
const toast = useToast();

const ALL_TYPES = "all";
const errorType = ref<string>(ALL_TYPES);
const sort = ref<"lastSeen" | "occurrences">("lastSeen");
const query = computed(() => ({
  sort: sort.value,
  ...(errorType.value === ALL_TYPES ? {} : { errorType: errorType.value }),
}));

const { data, pending, refresh } = await useApiFetch<{ errorTypes: string[]; errors: DaemonErrorRow[] }>(
  "/admin/errors",
  { query, withGameMode: false, withAccounts: false },
);

const { data: decoders } = await useApiFetch<{
  fallbackBuilds: FallbackDecodedBuild[];
  unknownProvenanceMatches: number;
}>("/admin/errors/decoders", { withGameMode: false, withAccounts: false });

const { data: versionBreakdown, refresh: refreshVersions } = await useApiFetch<{ versions: DaemonVersionRow[] }>(
  "/admin/errors/versions",
  { withGameMode: false, withAccounts: false },
);

const typeItems = computed(() => [
  { value: ALL_TYPES, label: "Tous les types" },
  ...(data.value?.errorTypes ?? []).map((type) => ({ value: type, label: type })),
]);
const sortItems = [
  { value: "lastSeen", label: "Vu en dernier" },
  { value: "occurrences", label: "Occurrences" },
];

const expanded = ref<string | null>(null);
const resolving = ref<string | null>(null);

async function resolve(row: DaemonErrorRow) {
  resolving.value = row.key;
  try {
    await $fetch("/admin/errors/resolve", {
      method: "POST",
      baseURL: config.public.apiBase,
      credentials: "include",
      body: { ids: row.ids },
    });
    await Promise.all([refresh(), refreshVersions()]);
  } catch {
    toast.add({ title: "Impossible de marquer l'erreur comme résolue", color: "error" });
  } finally {
    resolving.value = null;
  }
}

function versions(row: DaemonErrorRow): string {
  return [
    row.daemonVersion && `daemon ${row.daemonVersion}`,
    row.parserVersion && `parser ${row.parserVersion}`,
    row.heroprotocolVersion && `heroprotocol ${row.heroprotocolVersion}`,
  ]
    .filter(Boolean)
    .join(" · ");
}
</script>

<template>
  <div class="space-y-6">
    <div>
      <h1 class="font-heading text-2xl font-semibold">Erreurs daemon</h1>
      <p class="mt-1 max-w-2xl text-sm text-muted">
        Erreurs ouvertes remontées par les daemons (<code>POST /ingest/errors</code>), regroupées par empreinte.
        «&nbsp;Résolu&nbsp;» ferme le groupe ; il se rouvre si l'erreur revient.
      </p>
    </div>

    <div class="flex flex-wrap items-center gap-3">
      <USelectMenu v-model="errorType" :items="typeItems" value-key="value" label-key="label" class="w-48" />
      <USelectMenu v-model="sort" :items="sortItems" value-key="value" label-key="label" class="w-48" />
      <UButton variant="ghost" icon="i-heroicons-arrow-path" :loading="pending" @click="refresh()">Rafraîchir</UButton>
    </div>

    <p v-if="!pending && (data?.errors.length ?? 0) === 0" class="rounded-lg border border-border bg-surface px-4 py-8 text-center text-muted">
      Aucune erreur ouverte.
    </p>

    <ul v-else class="space-y-3">
      <li v-for="row in data?.errors ?? []" :key="row.key" class="rounded-lg border border-border bg-surface p-4">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2 text-xs">
              <UBadge variant="subtle" color="neutral">{{ row.errorType }}</UBadge>
              <span v-if="row.baseBuild" class="font-mono text-muted">build {{ row.baseBuild }}</span>
              <span class="text-muted">{{ versions(row) }}</span>
            </div>
            <p class="mt-2 break-words font-mono text-sm">{{ row.errorMessage }}</p>
          </div>
          <div class="shrink-0 text-right text-sm">
            <div class="font-mono text-lg">{{ row.occurrences }}×</div>
            <div class="text-xs text-muted">{{ row.affectedUsers }} joueur(s)</div>
          </div>
        </div>
        <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
          <span>Vu en dernier {{ formatDate(row.lastOccurredAt) }} · première fois {{ formatDate(row.firstOccurredAt) }}</span>
          <div class="flex gap-2">
            <UButton
              v-if="row.errorLog"
              size="xs"
              variant="ghost"
              @click="expanded = expanded === row.key ? null : row.key"
            >
              {{ expanded === row.key ? "Masquer la trace" : "Trace" }}
            </UButton>
            <UButton size="xs" variant="soft" :loading="resolving === row.key" @click="resolve(row)">Résolu</UButton>
          </div>
        </div>
        <pre
          v-if="expanded === row.key && row.errorLog"
          class="mt-3 max-h-80 overflow-auto rounded-md bg-background p-3 text-xs"
        >{{ row.errorLog }}</pre>
      </li>
    </ul>

    <section class="space-y-3">
      <div>
        <h2 class="font-heading text-lg font-semibold">Par version du daemon</h2>
        <p class="mt-1 max-w-2xl text-sm text-muted">
          Erreurs (ouvertes ou résolues) remontées par chaque release du daemon. «&nbsp;Nouvelles&nbsp;» : empreintes que
          cette release a été la première à remonter — une régression introduite par une release (bêta) apparaît là.
          À comparer avec la release précédente avant de promouvoir une bêta en stable.
        </p>
      </div>
      <p
        v-if="(versionBreakdown?.versions.length ?? 0) === 0"
        class="rounded-lg border border-border bg-surface px-4 py-6 text-center text-muted"
      >
        Aucune erreur remontée.
      </p>
      <table v-else class="w-full overflow-hidden rounded-lg border border-border bg-surface text-sm">
        <thead class="text-left text-xs text-muted">
          <tr>
            <th class="px-3 py-2">Daemon</th>
            <th class="px-3 py-2 text-right">Empreintes</th>
            <th class="px-3 py-2 text-right">Ouvertes</th>
            <th class="px-3 py-2 text-right">Nouvelles</th>
            <th class="px-3 py-2 text-right">Occurrences</th>
            <th class="px-3 py-2 text-right">Joueurs</th>
            <th class="px-3 py-2">Période</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in versionBreakdown?.versions ?? []" :key="row.daemonVersion" class="border-t border-border">
            <td class="px-3 py-2 font-mono">{{ row.daemonVersion }}</td>
            <td class="px-3 py-2 text-right font-mono">{{ row.fingerprints }}</td>
            <td class="px-3 py-2 text-right font-mono">{{ row.openFingerprints }}</td>
            <td class="px-3 py-2 text-right font-mono" :class="row.newFingerprints > 0 ? 'text-warning' : ''">
              {{ row.newFingerprints }}
            </td>
            <td class="px-3 py-2 text-right font-mono">{{ row.occurrences }}</td>
            <td class="px-3 py-2 text-right font-mono">{{ row.affectedUsers }}</td>
            <td class="px-3 py-2 text-xs text-muted">
              {{ formatDate(row.firstOccurredAt) }} → {{ formatDate(row.lastOccurredAt) }}
            </td>
          </tr>
        </tbody>
      </table>
    </section>

    <section class="space-y-3">
      <div>
        <h2 class="font-heading text-lg font-semibold">Matchs décodés par fallback</h2>
        <p class="mt-1 max-w-2xl text-sm text-muted">
          Matchs stockés dont le build était plus récent que tout décodeur <code>heroprotocol</code> du daemon,
          décodés avec un build plus ancien. Après un bump de <code>heroprotocol</code> dont les golden changent pour
          un de ces builds, ce nombre est ce qu'un bump de <code>MIN_PARSER_VERSION</code> ferait resynchroniser.
        </p>
      </div>
      <p
        v-if="(decoders?.fallbackBuilds.length ?? 0) === 0"
        class="rounded-lg border border-border bg-surface px-4 py-6 text-center text-muted"
      >
        Aucun match stocké décodé par fallback.
      </p>
      <table v-else class="w-full overflow-hidden rounded-lg border border-border bg-surface text-sm">
        <thead class="text-left text-xs text-muted">
          <tr>
            <th class="px-3 py-2">Build du replay</th>
            <th class="px-3 py-2">Décodeur</th>
            <th class="px-3 py-2 text-right">Matchs</th>
            <th class="px-3 py-2">Versions parser</th>
            <th class="px-3 py-2">Joués</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in decoders?.fallbackBuilds ?? []"
            :key="`${row.baseBuild}:${row.protocolBuild}`"
            class="border-t border-border"
          >
            <td class="px-3 py-2 font-mono">{{ row.baseBuild }}</td>
            <td class="px-3 py-2 font-mono">{{ row.protocolBuild }}</td>
            <td class="px-3 py-2 text-right font-mono">{{ row.matchCount }}</td>
            <td class="px-3 py-2 font-mono text-xs">{{ row.parserVersions.join(", ") }}</td>
            <td class="px-3 py-2 text-xs text-muted">
              {{ formatDate(row.firstPlayedAt) }} → {{ formatDate(row.lastPlayedAt) }}
            </td>
          </tr>
        </tbody>
      </table>
      <p v-if="decoders?.unknownProvenanceMatches" class="text-xs text-muted">
        {{ decoders.unknownProvenanceMatches }} match(s) sans décodeur connu (ingérés avant le parser 1.21) : impossible
        de savoir s'ils ont été décodés par fallback.
      </p>
    </section>
  </div>
</template>
