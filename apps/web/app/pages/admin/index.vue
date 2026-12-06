<script setup lang="ts">
import { type NewBuildAlert, newBuildBanner } from "~/utils/newBuildAlert";

definePageMeta({ middleware: "admin" });

useSeoMeta({ title: "Administration", robots: "noindex, nofollow" });

interface AdminFeature {
  to: string;
  icon: string;
  eyebrow: string;
  label: string;
  tone?: "brand" | "success" | "danger";
}

// One entry per admin-only tool -- add here as the admin surface grows.
const adminFeatures: AdminFeature[] = [
  {
    to: "/admin/calibrate",
    icon: "i-heroicons-viewfinder-circle",
    eyebrow: "Données spatiales",
    label: "Calibration des cartes",
    tone: "brand",
  },
  {
    to: "/admin/errors",
    icon: "i-heroicons-bug-ant",
    eyebrow: "Daemon",
    label: "Erreurs remontées",
    tone: "danger",
  },
  {
    to: "/admin/releases",
    icon: "i-heroicons-rocket-launch",
    eyebrow: "Daemon",
    label: "Releases et adoption",
    tone: "success",
  },
];

// Newest uploaded build vs. the latest published daemon's newest decoder (GET /admin/errors/new-build):
// a build ahead of it is being decoded through the parser's fallback by every daemon.
const { data: newBuild } = await useApiFetch<NewBuildAlert>("/admin/errors/new-build", {
  withGameMode: false,
  withAccounts: false,
});
const banner = computed(() => newBuildBanner(newBuild.value));
// Same newest uploaded build vs. the bundled talent data (scripts/sync-talent-details.ts, synced
// daily by .github/workflows/talent-data-sync.yml).
const talentNotice = computed(() => talentDataNotice(newBuild.value?.latestSeenBaseBuild, TALENT_INDEX.version));
</script>

<template>
  <div class="space-y-6">
    <h1 class="font-heading text-2xl font-semibold">Administration</h1>
    <p class="max-w-2xl text-sm text-muted">Outils réservés aux comptes admin.</p>

    <UAlert
      v-if="banner"
      color="warning"
      variant="subtle"
      icon="i-heroicons-exclamation-triangle"
      :title="banner.title"
      :description="banner.description"
      :actions="[{ label: 'Matchs décodés par fallback', to: '/admin/errors', color: 'warning', variant: 'outline' }]"
    />

    <UAlert
      v-if="talentNotice"
      color="info"
      variant="subtle"
      icon="i-heroicons-sparkles"
      :title="talentNotice.title"
      :description="talentNotice.description"
    />

    <div class="grid gap-3 sm:grid-cols-2">
      <UiTeaserLink
        v-for="feature in adminFeatures"
        :key="feature.to"
        :to="feature.to"
        :icon="feature.icon"
        :eyebrow="feature.eyebrow"
        :tone="feature.tone"
      >
        {{ feature.label }}
      </UiTeaserLink>
    </div>
  </div>
</template>
