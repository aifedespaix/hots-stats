<script setup lang="ts">
import type { MatchDetailPlayer } from "~/types/matches";

/**
 * One row per player, one icon per talent tier: the whole match's builds fit
 * in a single compact grid that reads like the in-game score screen, instead
 * of ten cards of text pills. The real talent name is the icon's tooltip and
 * alt text; a talent missing from the synced catalog (newer than the last
 * scripts/sync-talents.ts run) falls back to its name in text.
 */
defineProps<{
  players: MatchDetailPlayer[];
}>();

function pick(player: MatchDetailPlayer, tier: number) {
  return player.talents.find((t) => t.tier === tier) ?? null;
}
</script>

<template>
  <div class="space-y-3">
    <h2 class="font-heading text-lg font-medium">Talents</h2>
    <div class="overflow-x-auto rounded-lg border border-border bg-surface">
      <table class="w-full text-sm">
        <thead>
          <tr class="border-b border-border text-xs uppercase tracking-wide text-muted">
            <th class="px-3 py-2 text-left font-medium">Joueur</th>
            <th v-for="tier in TALENT_TIER_LEVELS" :key="tier" class="px-1 py-2 text-center font-mono font-medium">
              {{ tier }}
            </th>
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
              <template v-if="pick(player, tier)">
                <img
                  v-if="talentIconUrl(pick(player, tier)!.talentName)"
                  :src="talentIconUrl(pick(player, tier)!.talentName)!"
                  :alt="formatTalentName(pick(player, tier)!.talentName, player.heroName)"
                  :title="formatTalentName(pick(player, tier)!.talentName, player.heroName)"
                  width="32"
                  height="32"
                  loading="lazy"
                  class="mx-auto h-8 w-8 rounded border border-border"
                >
                <span v-else class="block max-w-24 truncate text-[11px] text-muted" :title="formatTalentName(pick(player, tier)!.talentName, player.heroName)">
                  {{ formatTalentName(pick(player, tier)!.talentName, player.heroName) }}
                </span>
              </template>
              <span v-else class="text-muted" aria-label="Pas de talent à ce palier">·</span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>
