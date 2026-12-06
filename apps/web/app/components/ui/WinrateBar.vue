<script setup lang="ts">
const tr = useT();
const props = withDefaults(
  defineProps<{
    winrate: number;
    marker?: number;
    centered?: boolean;
    size?: "sm" | "md";
    /** Games behind the winrate: when given, the bar stays neutral on a too-small sample (see sampledWinrateTone). */
    games?: number;
    /** What the colour compares with (default 50%): e.g. the hero's own winrate for its talents. */
    baseline?: number;
  }>(),
  { size: "md", centered: false, marker: undefined, games: undefined, baseline: 0.5 },
);

const tone = computed(() =>
  props.games === undefined
    ? winrateTone(props.winrate, props.baseline)
    : sampledWinrateTone(props.winrate, props.games, props.baseline),
);
const toneBgClass = computed(() =>
  tone.value === "success" ? "bg-success" : tone.value === "danger" ? "bg-danger" : "bg-muted",
);
const toneTextClass = computed(() => TONE_TEXT_CLASS[tone.value]);
// Redundant glyph so the win/loss side never relies on colour alone (F3).
const glyph = computed(() => (tone.value === "default" ? null : winrateGlyph(props.winrate, props.baseline)));
const ariaLabel = computed(() => tr("Taux de victoire : {n}", { n: formatPercent(props.winrate) }));

const segment = computed(() => {
  const pct = props.winrate * 100;
  if (props.centered) {
    const left = Math.min(50, pct);
    const width = Math.abs(pct - 50);
    return { left: `${left}%`, width: `${width}%` };
  }
  return { left: "0%", width: `${Math.min(100, Math.max(0, pct))}%` };
});

const heightClass = computed(() => (props.size === "sm" ? "h-1.5" : "h-2"));
</script>

<template>
  <div class="flex w-full items-center gap-1.5">
    <div class="relative min-w-0 flex-1" :class="heightClass" role="img" :aria-label="ariaLabel">
      <div class="h-full w-full overflow-hidden rounded-full bg-background">
        <span
          class="absolute inset-y-0 rounded-full"
          :class="toneBgClass"
          :style="{ left: segment.left, width: segment.width }"
        />
        <span v-if="centered" class="absolute inset-y-0 w-px bg-border" style="left: 50%" />
      </div>
      <span
        v-if="marker !== undefined"
        class="absolute -top-0.5 h-[calc(100%+4px)] w-px -translate-x-1/2 bg-foreground/70"
        :style="{ left: `${Math.min(100, Math.max(0, Math.round(marker * 100)))}%` }"
      />
    </div>
    <span v-if="glyph" class="shrink-0 text-[0.625rem] leading-none" :class="toneTextClass" aria-hidden="true">
      {{ glyph }}
    </span>
  </div>
</template>
