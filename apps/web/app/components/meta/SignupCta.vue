<script setup lang="ts">
withDefaults(defineProps<{ title?: string; text?: string }>(), {
  title: "Et toi, tu joues comment ?",
  text: "Connecte-toi et installe le daemon : tes replays sont analysés automatiquement -- winrate par héros et par carte, talents, progression, adversaires croisés, live draft.",
});
const { data: authData } = await useAuthUser();
</script>

<template>
  <aside class="rounded-xl border border-brand/40 bg-brand/10 p-5 sm:p-6">
    <h2 class="font-heading text-lg font-semibold">{{ title }}</h2>
    <p class="mt-1.5 max-w-2xl text-sm text-muted">{{ text }}</p>
    <div class="mt-4 flex flex-wrap gap-2">
      <UButton v-if="authData?.user" to="/dashboard" color="primary" icon="i-heroicons-squares-2x2">Ouvrir mon dashboard</UButton>
      <UButton v-else to="/login" color="primary" icon="i-heroicons-arrow-right-on-rectangle">Créer mon compte gratuitement</UButton>
    </div>
  </aside>
</template>
