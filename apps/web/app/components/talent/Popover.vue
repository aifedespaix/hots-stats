<script setup lang="ts">
const tr = useT();
/**
 * Wraps any talent display (icon, label) with its tooltip card
 * (TalentTooltipCard): opens on hover on desktop and on tap on touch screens.
 */
withDefaults(
  defineProps<{
    talentId: string;
    heroName: string;
    gameVersion?: string | null;
    showAlternatives?: boolean;
    side?: "top" | "bottom" | "left" | "right";
  }>(),
  { gameVersion: null, showAlternatives: false, side: "top" },
);
</script>

<template>
  <UPopover mode="hover" enable-touch :open-delay="120" :close-delay="80" :content="{ side, sideOffset: 6, collisionPadding: 8 }">
    <slot />
    <template #content>
      <TalentTooltipCard
        :talent-id="talentId"
        :hero-name="heroName"
        :game-version="gameVersion"
        :show-alternatives="showAlternatives"
      />
    </template>
  </UPopover>
</template>
