<script setup lang="ts">
const tr = useT();
definePageMeta({ layout: "blank" });

const { data } = await useAuthUser();
if (data.value?.user) {
  await navigateTo("/dashboard");
}

const { data: providers } = await useAuthProviders();

// Reachable and followed, but not indexed: the landing page (/) is the one
// that should rank for the site's name and "stats HotS".
useSiteSeo({
  title: "Connexion",
  description: tr("Connecte-toi pour accéder à tes statistiques Heroes of the Storm sur HotS Analytics."),
  path: "/login",
  image: "/og/login.png",
  index: false,
});
</script>

<template>
  <main class="flex min-h-screen items-center justify-center p-4 sm:p-8">
    <UCard class="w-full max-w-sm">
      <div class="mb-1 flex items-center gap-2.5">
        <img src="/favicon.svg" alt="" width="32" height="32" class="h-8 w-8">
        <h1 class="font-heading text-2xl">{{ $tr(`HotS Analytics`) }}</h1>
      </div>
      <p class="text-muted text-sm mb-6">{{ $tr(`Connecte-toi pour accéder à tes statistiques.`) }}</p>
      <div class="flex flex-col gap-3">
        <UButton
          :to="googleLoginUrl()"
          external
          block
          color="primary"
          size="lg"
          icon="i-simple-icons-google"
        >
          {{ $tr(`Se connecter avec Google`) }}
        </UButton>
        <UButton
          v-if="providers?.battlenet"
          :to="battlenetLoginUrl()"
          external
          block
          color="info"
          size="lg"
          icon="i-simple-icons-battledotnet"
        >
          {{ $tr(`Se connecter avec Battle.net`) }}
        </UButton>
      </div>
      <p class="mt-6 text-center text-xs text-muted">
        {{ $tr(`Pas encore prêt ?`) }}
        <NuxtLink to="/meta" class="text-brand hover:underline">{{ $tr(`Découvre les stats de la communauté`) }}</NuxtLink>
      </p>
    </UCard>
  </main>
</template>
