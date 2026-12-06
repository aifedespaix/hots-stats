<script setup lang="ts">
const props = defineProps<{ title?: string; text?: string }>();
const { t } = usePublicI18n();
const { data: authData } = await useAuthUser();
</script>

<template>
  <aside class="rounded-xl border border-brand/40 bg-brand/10 p-5 sm:p-6">
    <h2 class="font-heading text-lg font-semibold">{{ props.title ?? t.cta.title }}</h2>
    <p class="mt-1.5 max-w-2xl text-sm text-muted">{{ props.text ?? t.cta.text }}</p>
    <div class="mt-4 flex flex-wrap gap-2">
      <UButton v-if="authData?.user" to="/dashboard" color="primary" icon="i-heroicons-squares-2x2">{{ t.cta.openDashboard }}</UButton>
      <UButton v-else to="/login" color="primary" icon="i-heroicons-arrow-right-on-rectangle">{{ t.cta.create }}</UButton>
    </div>
  </aside>
</template>
