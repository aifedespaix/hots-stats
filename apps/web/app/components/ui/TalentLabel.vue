<script setup lang="ts">
/** Talent icon + real name (see scripts/sync-talents.ts); text only when the talent isn't in the catalog. */
const props = withDefaults(defineProps<{ talentName: string; heroName: string; size?: number }>(), { size: 24 });
const label = computed(() => formatTalentName(props.talentName, props.heroName));
const icon = computed(() => talentIconUrl(props.talentName));
</script>

<template>
  <span class="inline-flex min-w-0 items-center gap-2">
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
    <span class="min-w-0 truncate">{{ label }}</span>
  </span>
</template>
