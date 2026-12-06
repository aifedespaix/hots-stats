<script setup lang="ts">
import type { FaceAFaceSignatureHero } from "@hots-stats/shared-types";

defineProps<{
  me: FaceAFaceSignatureHero[];
  friend: FaceAFaceSignatureHero[];
  meName: string;
  friendName: string;
}>();
</script>

<template>
  <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
    <UiComparisonColumn :title="meName" accent="brand">
      <div v-for="hero in me" :key="hero.heroId" class="flex items-center gap-3 rounded-lg border border-border bg-surface p-3">
        <HeroesHeroAvatar :hero-id="hero.heroId" :name="hero.heroName" :size="32" />
        <div class="min-w-0 flex-1">
          <div class="flex items-center justify-between gap-2">
            <p class="truncate font-medium">{{ hero.heroName }}</p>
            <span
              v-if="hero.smallSample"
              class="shrink-0 rounded-full bg-background px-2 py-0.5 text-[10px] text-muted"
              :title="$tr(`Moins de 5 parties jouées : échantillon réduit`)"
            >
              {{ $tr(`Peu de parties`) }}
            </span>
          </div>
          <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            <span :class="TONE_TEXT_CLASS[winrateTone(hero.winrate)]">{{ formatPercent(hero.winrate) }} {{ $tr(`winrate`) }}</span>
            <span>{{ $tr(`KDA`) }} {{ formatAvg(hero.kda) }}</span>
            <span>{{ hero.gamesPlayed }} {{ $tr(`partie`) }}{{ hero.gamesPlayed > 1 ? "s" : "" }}</span>
          </div>
        </div>
      </div>
      <p v-if="me.length === 0" class="rounded-lg border border-border bg-surface p-4 text-center text-sm text-muted">
        {{ $tr(`Pas encore de héros signature.`) }}
      </p>
    </UiComparisonColumn>

    <UiComparisonColumn :title="friendName" accent="accent">
      <div
        v-for="hero in friend"
        :key="hero.heroId"
        class="flex items-center gap-3 rounded-lg border border-border bg-surface p-3"
      >
        <HeroesHeroAvatar :hero-id="hero.heroId" :name="hero.heroName" :size="32" />
        <div class="min-w-0 flex-1">
          <div class="flex items-center justify-between gap-2">
            <p class="truncate font-medium">{{ hero.heroName }}</p>
            <span
              v-if="hero.smallSample"
              class="shrink-0 rounded-full bg-background px-2 py-0.5 text-[10px] text-muted"
              :title="$tr(`Moins de 5 parties jouées : échantillon réduit`)"
            >
              {{ $tr(`Peu de parties`) }}
            </span>
          </div>
          <div class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
            <span :class="TONE_TEXT_CLASS[winrateTone(hero.winrate)]">{{ formatPercent(hero.winrate) }} {{ $tr(`winrate`) }}</span>
            <span>{{ $tr(`KDA`) }} {{ formatAvg(hero.kda) }}</span>
            <span>{{ hero.gamesPlayed }} {{ $tr(`partie`) }}{{ hero.gamesPlayed > 1 ? "s" : "" }}</span>
          </div>
        </div>
      </div>
      <p v-if="friend.length === 0" class="rounded-lg border border-border bg-surface p-4 text-center text-sm text-muted">
        {{ $tr(`Pas encore de héros signature.`) }}
      </p>
    </UiComparisonColumn>
  </div>
</template>
