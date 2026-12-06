<script setup lang="ts">
import { APP_LOCALES, type AppLocale } from "~/utils/gameNames";

/**
 * FR / EN switch of the whole site: interface, hero/map/role names, talents.
 * On a /meta page it moves to that page's twin URL (see useAppLocale).
 */
const { locale, setLocale } = useAppLocale();
const LABELS: Record<AppLocale, string> = { fr: "Français", en: "English" };
</script>

<template>
  <div class="inline-flex items-center rounded-full border border-border p-0.5 text-[11px]" role="radiogroup" aria-label="Langue / Language">
    <button
      v-for="code in APP_LOCALES"
      :key="code"
      type="button"
      role="radio"
      :aria-checked="locale === code"
      :lang="code"
      :title="LABELS[code]"
      class="rounded-full px-2 py-0.5 font-semibold uppercase transition-colors"
      :class="locale === code ? 'bg-brand/15 text-brand' : 'text-muted hover:text-foreground'"
      @click="setLocale(code)"
    >
      {{ code }}
    </button>
  </div>
</template>
