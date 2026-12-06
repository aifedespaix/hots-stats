<script setup lang="ts">
import type { TalentLanguage } from "~/types/talents";

/** FR / EN / FR+EN switch for talent names (stored in a cookie, see useTalentLanguage). */
const { language, setLanguage } = useTalentLanguage();
const OPTIONS: { value: TalentLanguage; label: string; title: string }[] = [
  { value: "fr", label: "FR", title: "Noms des talents en français" },
  { value: "en", label: "EN", title: "Noms des talents en anglais" },
  { value: "both", label: "FR+EN", title: "Français, avec le nom anglais en dessous" },
];
</script>

<template>
  <div class="inline-flex items-center rounded-full border border-border p-0.5 text-[11px]" role="radiogroup" aria-label="Langue des talents">
    <button
      v-for="option in OPTIONS"
      :key="option.value"
      type="button"
      role="radio"
      :aria-checked="language === option.value"
      :title="option.title"
      class="rounded-full px-2 py-0.5 font-medium transition-colors"
      :class="language === option.value ? 'bg-brand/15 text-brand' : 'text-muted hover:text-foreground'"
      @click="setLanguage(option.value)"
    >
      {{ option.label }}
    </button>
  </div>
</template>
