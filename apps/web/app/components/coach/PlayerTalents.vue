<script setup lang="ts">
import type { MatchDetailPlayer } from "~/types/matches";

/**
 * One row per player, one icon per talent tier: the whole match's builds fit
 * in a single compact grid that reads like the in-game score screen, instead
 * of ten cards of text pills. Hovering (or tapping) an icon shows what the
 * talent does, the other choices of that tier, and a warning when it changed
 * since this game (TalentTooltipCard); each row can copy its in-game build
 * code. A talent missing from the synced catalog falls back to its name.
 */
const props = withDefaults(
  defineProps<{
    players: MatchDetailPlayer[];
    gameVersion?: string | null;
  }>(),
  { gameVersion: null },
);

const { primary } = useTalentLanguage();

function pick(player: MatchDetailPlayer, tier: number) {
  return player.talents.find((t) => t.tier === tier) ?? null;
}

function picksOf(player: MatchDetailPlayer) {
  return player.talents.map((t) => ({ tier: t.tier, talentId: t.talentName }));
}

const gameBuild = computed(() => buildOfVersion(props.gameVersion));
const dataBuild = buildOfVersion(TALENT_INDEX.version);
/** A game played before the latest patch: some talents may have changed (each icon says which). */
const olderThanData = computed(() => gameBuild.value !== null && dataBuild !== null && gameBuild.value < dataBuild);
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 class="font-heading text-lg font-medium">{{ $tr(`Talents`) }}</h2>
      <span class="hidden text-xs text-muted sm:inline">{{ $tr(`Survole un talent pour sa description`) }}</span>
    </div>
    <div class="overflow-x-auto rounded-lg border border-border bg-surface">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b border-border text-xs uppercase tracking-wide text-muted">
            <th class="px-3 py-2 text-left font-medium">{{ $tr(`Joueur`) }}</th>
            <th v-for="tier in TALENT_TIER_LEVELS" :key="tier" class="px-1 py-2 text-center font-mono font-medium">
              {{ tier }}
            </th>
            <th class="px-2 py-2 text-center font-medium"><span class="sr-only">{{ $tr(`Build`) }}</span></th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(player, index) in players"
            :key="player.id"
            class="border-b border-border/60 last:border-0"
            :class="index > 0 && players[index - 1]!.team !== player.team ? 'border-t-2 border-t-border' : ''"
          >
            <td class="whitespace-nowrap px-3 py-1.5">
              <span class="font-medium">{{ player.heroName }}</span>
              <span class="ml-1.5 font-mono text-xs text-muted">{{ player.battletag }}</span>
            </td>
            <td v-for="tier in TALENT_TIER_LEVELS" :key="tier" class="px-1 py-1.5 text-center">
              <TalentPopover
                v-if="pick(player, tier)"
                :talent-id="pick(player, tier)!.talentName"
                :hero-name="player.heroName"
                :game-version="gameVersion"
                show-alternatives
              >
                <button
                  type="button"
                  class="mx-auto block rounded transition-transform hover:scale-110 focus-visible:scale-110"
                  :aria-label="formatTalentName(pick(player, tier)!.talentName, player.heroName, primary)"
                >
                  <TalentPickIcon
                    :talent-id="pick(player, tier)!.talentName"
                    :hero-name="player.heroName"
                    :game-version="gameVersion"
                  />
                </button>
              </TalentPopover>
              <span v-else class="text-muted" :aria-label="$tr(`Pas de talent à ce palier`)">·</span>
            </td>
            <td class="px-1 py-1.5 text-center">
              <TalentBuildCodeButton :hero-name="player.heroName" :picks="picksOf(player)" :game-version="gameVersion" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="text-xs text-muted">
      <UIcon name="i-heroicons-clipboard-document" class="mr-1 inline h-3.5 w-3.5" />{{ $tr(`copie le code de build d'un joueur (`) }}<span class="font-mono">{{ $tr(`[T…,Héros]`) }}</span>{{ $tr(`) et colle-le dans le chat du jeu pour le charger.`) }}
      <template v-if="olderThanData">
        {{ $tr(`Partie jouée avant le patch`) }} {{ patchLabel(TALENT_INDEX.version) }} {{ $tr(`: les descriptions sont celles d'aujourd'hui, un`) }} <span class="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-accent text-[9px] font-bold text-background">!</span> {{ $tr(`signale les talents qui ont changé depuis.`) }}
      </template>
    </p>
  </div>
</template>
