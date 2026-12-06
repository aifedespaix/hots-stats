<script setup lang="ts">
// "/" is two pages: the dashboard for a signed-in player, and the public,
// indexable landing for everyone else (anonymous visitors, crawlers). It used
// to redirect anonymous visitors to /login, which left the site's home page
// out of search engines entirely.
definePageMeta({ layout: false });

const { data: authData } = await useAuthUser();
const signedIn = computed(() => !!authData.value?.user);
</script>

<template>
  <NuxtLayout :name="signedIn ? 'default' : 'public'">
    <HomeDashboard v-if="signedIn" />
    <HomeLanding v-else />
  </NuxtLayout>
</template>
