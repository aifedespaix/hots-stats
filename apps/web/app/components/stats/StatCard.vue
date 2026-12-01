<script setup lang="ts">
/**
 * Generic KPI card shell used by the "Dashboard" section: colored gradient
 * frame, icon badge, an optional headline value, and a slot for whatever
 * rich content the card needs (a mini-stat row, a ranked list, ...). Kept
 * free of any matches-specific logic so it's trivially reusable on other
 * pages (e.g. the Diagnostic page).
 */
withDefaults(
  defineProps<{
    title: string;
    icon: string;
    tone?: "primary" | "accent" | "success" | "danger";
    value?: string;
    valueSub?: string;
    loading?: boolean;
  }>(),
  { tone: "primary", value: undefined, valueSub: undefined, loading: false },
);

// Tone only tints the small icon. The card itself stays a plain surface: a
// red frame around "Analyse des cartes" or a green one around "Héros
// favoris" read as a verdict (good/bad) the data doesn't make -- colour is
// reserved for winrates and results.
const iconToneClasses: Record<string, string> = {
  primary: "text-brand",
  accent: "text-accent",
  success: "text-success",
  danger: "text-danger",
};
</script>

<template>
  <div class="relative rounded-lg border border-border bg-surface p-4 sm:p-5">
    <div class="flex items-start justify-between gap-3">
      <div class="min-w-0 flex-1">
        <p class="text-xs font-medium uppercase tracking-wide text-muted">{{ title }}</p>
        <UiSkeletonBlock v-if="loading" class="mt-2 h-8 w-16 rounded bg-border/50" />
        <p v-else-if="value !== undefined" class="mt-1 truncate font-mono text-2xl font-semibold leading-none tabular-nums sm:text-3xl">
          {{ value }}
        </p>
        <p v-if="!loading && valueSub" class="mt-1.5 truncate text-xs text-muted">{{ valueSub }}</p>
      </div>
      <UIcon :name="icon" class="h-4 w-4 shrink-0" :class="iconToneClasses[tone]" />
    </div>

    <div class="mt-3.5">
      <div v-if="loading" class="space-y-1.5">
        <UiSkeletonBlock class="h-6 w-full rounded bg-border/40" />
        <UiSkeletonBlock class="h-6 w-full rounded bg-border/40" />
        <UiSkeletonBlock class="h-6 w-2/3 rounded bg-border/40" />
      </div>
      <slot v-else />
    </div>
  </div>
</template>
