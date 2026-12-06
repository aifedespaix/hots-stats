<script setup lang="ts">
/**
 * A picked talent's icon, flagged with a small warning badge when the talent
 * changed (or was removed) since the game it was picked in.
 */
const props = withDefaults(
  defineProps<{ talentId: string; heroName: string; gameVersion?: string | null; size?: number }>(),
  { gameVersion: null, size: 32 },
);
const { file } = useHeroTalents(() => props.heroName);
const { primary } = useTalentLanguage();
const icon = computed(() => talentIconUrl(props.talentId));
const name = computed(() => formatTalentName(props.talentId, props.heroName, primary.value));
const outdated = computed(() => {
  if (!file.value || !props.gameVersion) return false;
  const kind = talentVersionStatus(findTalent(file.value, props.talentId), props.gameVersion, file.value).kind;
  return kind === "changed" || kind === "retired";
});
</script>

<template>
  <span class="relative inline-block shrink-0">
    <img
      v-if="icon"
      :src="icon"
      alt=""
      :width="size"
      :height="size"
      loading="lazy"
      class="max-w-none rounded border border-border"
      :style="{ width: `${size}px`, height: `${size}px` }"
    >
    <span v-else class="block max-w-24 truncate text-[11px] text-muted">{{ name }}</span>
    <span
      v-if="outdated"
      class="absolute -right-1 -top-1 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-accent text-[9px] font-bold text-background"
      :aria-label="$tr(`Talent modifié depuis cette partie`)"
    >!</span>
  </span>
</template>
