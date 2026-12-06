<script setup lang="ts">
import { PUBLIC_META_MIN_GAMES, type PublicHeroStats } from "@hots-stats/shared-types";

const props = defineProps<{ heroes: PublicHeroStats[] }>();
const { t, paths, role, kda } = usePublicI18n();

type SortKey = "heroName" | "gamesPlayed" | "pickRate" | "winrate" | "kda" | "avgKillParticipation";
const sortKey = ref<SortKey>("gamesPlayed");
const sortDir = ref<"asc" | "desc">("desc");

function kdaOf(hero: PublicHeroStats) {
  return computeKdaRatio(hero.avgKills, hero.avgDeaths, hero.avgAssists) ?? Number.POSITIVE_INFINITY;
}

const sorted = computed(() => {
  const dir = sortDir.value === "asc" ? 1 : -1;
  return [...props.heroes].sort((a, b) => {
    if (sortKey.value === "heroName") return dir * a.heroName.localeCompare(b.heroName);
    const va = sortKey.value === "kda" ? kdaOf(a) : a[sortKey.value];
    const vb = sortKey.value === "kda" ? kdaOf(b) : b[sortKey.value];
    return dir * (va - vb) || a.heroName.localeCompare(b.heroName);
  });
});

function sortBy(key: SortKey) {
  if (sortKey.value === key) sortDir.value = sortDir.value === "asc" ? "desc" : "asc";
  else {
    sortKey.value = key;
    sortDir.value = key === "heroName" ? "asc" : "desc";
  }
}

function ariaSort(key: SortKey) {
  if (sortKey.value !== key) return "none";
  return sortDir.value === "asc" ? "ascending" : "descending";
}

const columns = computed<{ key: SortKey; label: string; numeric: boolean }[]>(() => [
  { key: "heroName", label: t.value.table.hero, numeric: false },
  { key: "gamesPlayed", label: t.value.table.games, numeric: true },
  { key: "pickRate", label: t.value.table.popularity, numeric: true },
  { key: "winrate", label: t.value.table.winrate, numeric: true },
  { key: "kda", label: t.value.table.kda, numeric: true },
  { key: "avgKillParticipation", label: t.value.table.kp, numeric: true },
]);
</script>

<template>
  <div class="overflow-x-auto rounded-lg border border-border">
    <table class="w-full min-w-[640px] text-sm">
      <thead class="bg-surface text-left text-xs uppercase tracking-wide text-muted">
        <tr>
          <th
            v-for="column in columns"
            :key="column.key"
            scope="col"
            :aria-sort="ariaSort(column.key)"
            class="px-3 py-2.5"
            :class="column.numeric ? 'text-right' : ''"
          >
            <button type="button" class="inline-flex items-center gap-1 hover:text-foreground" @click="sortBy(column.key)">
              {{ column.label }}
              <UIcon
                v-if="sortKey === column.key"
                :name="sortDir === 'asc' ? 'i-heroicons-chevron-up' : 'i-heroicons-chevron-down'"
                class="h-3.5 w-3.5"
              />
            </button>
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="hero in sorted" :key="hero.heroId" class="border-t border-border" :class="hero.gamesPlayed === 0 ? 'opacity-60' : ''">
          <th scope="row" class="px-3 py-2 text-left font-normal">
            <NuxtLink :to="paths.hero(hero.heroId)" class="flex items-center gap-2.5 hover:text-brand">
              <HeroesHeroAvatar decorative :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="28" />
              <span>
                <span class="block font-medium">{{ hero.heroName }}</span>
                <span class="block text-xs text-muted">{{ role(hero.heroRole) }}</span>
              </span>
            </NuxtLink>
          </th>
          <td class="px-3 py-2 text-right font-mono">{{ hero.gamesPlayed }}</td>
          <td class="px-3 py-2 text-right font-mono">{{ formatPercent(hero.pickRate) }}</td>
          <td class="px-3 py-2 text-right font-mono">
            <span
              v-if="hero.gamesPlayed > 0"
              :class="hero.gamesPlayed >= PUBLIC_META_MIN_GAMES ? TONE_TEXT_CLASS[winrateTone(hero.winrate)] : 'text-muted'"
              :title="hero.gamesPlayed < PUBLIC_META_MIN_GAMES ? t.table.smallSample : undefined"
            >
              {{ formatPercent(hero.winrate) }}<span v-if="hero.gamesPlayed < PUBLIC_META_MIN_GAMES">*</span>
            </span>
            <span v-else class="text-muted">-</span>
          </td>
          <td class="px-3 py-2 text-right font-mono">
            {{ hero.gamesPlayed > 0 ? kda(computeKdaRatio(hero.avgKills, hero.avgDeaths, hero.avgAssists)) : "-" }}
          </td>
          <td class="px-3 py-2 text-right font-mono">
            {{ hero.gamesPlayed > 0 ? formatPercent(hero.avgKillParticipation) : "-" }}
          </td>
        </tr>
      </tbody>
    </table>
  </div>
</template>
