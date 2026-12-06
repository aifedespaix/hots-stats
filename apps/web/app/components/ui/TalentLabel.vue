<script setup lang="ts">
import { TalentPopover } from "#components";

/**
 * Talent icon + real name (scripts/sync-talents.ts / sync-talent-details.ts),
 * in the player's talent language (FR / EN / both), with its description on
 * hover/tap. Text only when the talent isn't in the catalog.
 */
const props = withDefaults(
  defineProps<{
    talentName: string;
    heroName: string;
    size?: number;
    /** Game the talent was picked in: warns when it changed since. */
    gameVersion?: string | null;
    showAlternatives?: boolean;
    /** Disable the hover card (e.g. inside another popover). */
    noTooltip?: boolean;
    /** Let the name wrap (up to 2 lines) instead of truncating it: for narrow columns. */
    wrap?: boolean;
  }>(),
  { size: 24, gameVersion: null, showAlternatives: false, noTooltip: false, wrap: false },
);
const { primary, secondary } = useTalentLanguage();
const label = computed(() => formatTalentName(props.talentName, props.heroName, primary.value));
const secondaryLabel = computed(() => {
  if (!secondary.value) return null;
  const other = formatTalentName(props.talentName, props.heroName, secondary.value);
  return other !== label.value ? other : null;
});
const icon = computed(() => talentIconUrl(props.talentName));
</script>

<template>
  <component
    :is="noTooltip ? 'span' : TalentPopover"
    v-bind="noTooltip ? {} : { talentId: talentName, heroName, gameVersion, showAlternatives }"
  >
    <span class="inline-flex min-w-0 items-center gap-2" :class="noTooltip ? '' : 'cursor-help'">
      <img
        v-if="icon"
        :src="icon"
        alt=""
        :width="size"
        :height="size"
        loading="lazy"
        class="shrink-0 rounded border border-border"
        :style="{ width: `${size}px`, height: `${size}px` }"
      >
      <span class="min-w-0">
        <span class="block" :class="wrap ? 'line-clamp-2 hyphens-auto break-words' : 'truncate'">{{ label }}</span>
        <span v-if="secondaryLabel" class="block truncate text-[0.85em] font-normal text-muted">{{ secondaryLabel }}</span>
      </span>
    </span>
  </component>
</template>
