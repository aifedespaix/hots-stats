<script setup lang="ts">
import type { HeroMatchupEntry } from "@hots-stats/shared-types";
import { NuxtLink } from "#components";

defineProps<{
  title: string;
  tone: "success" | "danger";
  entries: HeroMatchupEntry[];
  emptyMessage: string;
  /** Makes each row a link (the public "X contre Y" pages). */
  linkFor?: (entry: HeroMatchupEntry) => string;
}>();

// Also used by the dashboard (French): on a private page the locale is "fr".
const { t, role } = usePublicI18n();
</script>

<template>
  <div>
    <p class="mb-2 text-xs font-semibold uppercase tracking-wide" :class="tone === 'success' ? 'text-success' : 'text-danger'">
      {{ title }}
    </p>
    <ol v-if="entries.length > 0" class="space-y-2">
      <li v-for="(entry, index) in entries" :key="entry.heroId">
        <component
          :is="linkFor ? NuxtLink : 'div'"
          :to="linkFor ? linkFor(entry) : undefined"
          class="flex items-center gap-3 rounded-lg border border-border bg-surface p-3"
          :class="{ 'opacity-70': entry.smallSample, 'transition-colors hover:border-brand': linkFor }"
        >
          <span class="w-5 shrink-0 text-center text-sm">{{ rankMedal(index) }}</span>
          <HeroesHeroAvatar decorative :hero-id="entry.heroId" :name="entry.heroName" :role="entry.heroRole" :size="28" />
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-medium">{{ entry.heroName }}</span>
            <span class="block text-xs text-muted">{{ role(entry.heroRole) }}</span>
          </span>
          <span class="shrink-0 text-right">
            <span
              class="block font-mono text-sm font-semibold"
              :class="entry.smallSample ? 'text-muted' : tone === 'success' ? 'text-success' : 'text-danger'"
            >
              {{ formatSignedPercent(entry.deltaWinrate) }}
            </span>
            <span class="block font-mono text-xs text-muted">
              {{ formatPercent(entry.winrate) }} · {{ t.stat.gamesCount(entry.gamesPlayed) }}
              <template v-if="entry.smallSample"> · {{ t.stat.smallSample.toLowerCase() }}</template>
            </span>
          </span>
        </component>
      </li>
    </ol>
    <p v-else class="rounded-lg border border-border bg-surface p-4 text-center text-sm text-muted">
      {{ emptyMessage }}
    </p>
  </div>
</template>
