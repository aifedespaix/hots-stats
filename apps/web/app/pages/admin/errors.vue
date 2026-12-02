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
    await refresh();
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
  </div>
</template>
