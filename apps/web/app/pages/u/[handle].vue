<script setup lang="ts">
import type { PublicProfileResponse } from "~/types/analytics";

definePageMeta({ layout: "public" });

const route = useRoute();
const handle = route.params.handle as string;

// Public, unauthenticated share card: always the account's all-time stats,
// never scoped to whichever anonymous visitor's local game-mode filter --
// the same link must show the same numbers to everyone.
const { data, error } = await useApiFetch<PublicProfileResponse>(`/public/u/${handle}`, { withGameMode: false });

if (error.value) {
  throw createError({ statusCode: 404, statusMessage: "Profil introuvable", fatal: true });
}

const profile = data.value!.profile;
const summary = data.value!.summary;

const description = `${profile.displayName} a joué ${summary.gamesPlayed} parties (${formatPercent(summary.winrate)} de victoires) sur Heroes of the Storm.`;

useSiteSeo({
  title: profile.displayName,
  description,
  path: `/u/${handle}`,
  type: "profile",
  image: profile.avatarUrl ?? "/og/u-[handle].png",
});
</script>

<template>
  <div v-if="data" class="mx-auto max-w-3xl space-y-8">
    <div class="flex items-center gap-4">
      <PlayersPlayerAvatar :avatar-url="profile.avatarUrl" :display-name="profile.displayName" />
      <div class="min-w-0">
        <h1 class="break-words font-heading text-2xl font-semibold">{{ profile.displayName }}</h1>
        <p v-if="profile.battletag" class="break-all font-mono text-sm text-muted">{{ profile.battletag }}</p>
      </div>
    </div>

    <StatsAccountSummaryStats :summary="summary" />

    <div v-if="data.topHeroes.length > 0">
      <h2 class="mb-3 font-heading text-lg font-medium">{{ $tr(`Héros les plus joués`) }}</h2>
      <div class="grid gap-3 sm:grid-cols-2">
        <div
          v-for="hero in data.topHeroes"
          :key="hero.heroId"
          class="flex items-center justify-between rounded-lg border border-border bg-surface p-4"
        >
          <div>
            <p class="font-medium">{{ hero.heroName }}</p>
            <p class="text-xs text-muted">{{ hero.gamesPlayed }} {{ $tr(`parties`) }}</p>
          </div>
          <span class="font-mono text-sm" :class="TONE_TEXT_CLASS[winrateTone(hero.winrate)]">
            {{ formatPercent(hero.winrate) }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
