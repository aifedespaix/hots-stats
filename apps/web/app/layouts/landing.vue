<script setup lang="ts">
const links = [
  { href: "#fonctionnalites", label: "Fonctionnalités" },
  { href: "/meta", label: "Méta" },
  { href: "#installation", label: "Installation" },
  { href: "#faq", label: "Questions" },
];
</script>

<template>
  <div class="min-h-screen bg-background font-body text-foreground">
    <a
      href="#contenu"
      class="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-brand focus:px-3 focus:py-2 focus:text-white"
    >
      Aller au contenu
    </a>

    <header class="sticky top-0 z-40 border-b border-border/70 bg-background/85 backdrop-blur">
      <div class="mx-auto flex max-w-7xl items-center justify-between gap-6 px-5 py-3 sm:px-8">
        <NuxtLink to="/" class="flex shrink-0 items-center gap-2.5" aria-label="HotS Analytics, accueil">
          <img src="/favicon.svg" alt="" width="32" height="32" class="h-8 w-8">
          <span class="font-heading text-lg font-semibold tracking-tight">HotS Analytics</span>
        </NuxtLink>

        <nav aria-label="Sections" class="hidden items-center gap-7 text-sm text-muted md:flex">
          <a v-for="link in links" :key="link.href" :href="link.href" class="transition-colors hover:text-foreground">
            {{ link.label }}
          </a>
        </nav>

        <div class="flex items-center gap-2 sm:gap-3">
          <NuxtLink
            to="/login"
            class="hidden rounded-md px-3 py-2 text-sm text-muted transition-colors hover:text-foreground sm:block"
          >
            Se connecter
          </NuxtLink>
          <UButton to="/login" color="primary" size="md" class="whitespace-nowrap">Créer mon compte</UButton>
        </div>
      </div>
    </header>

    <main id="contenu">
      <slot />
    </main>

    <footer class="border-t border-border">
      <div class="mx-auto flex max-w-7xl flex-col gap-8 px-5 py-12 sm:px-8 md:flex-row md:items-start md:justify-between">
        <div class="max-w-md">
          <div class="flex items-center gap-2.5">
            <img src="/favicon.svg" alt="" width="28" height="28" class="h-7 w-7">
            <span class="font-heading text-base font-semibold tracking-tight">HotS Analytics</span>
          </div>
          <p class="mt-4 text-sm leading-relaxed text-muted">
            Projet de fans, non affilié à Blizzard Entertainment. Heroes of the Storm est une marque de
            Blizzard Entertainment, Inc.
          </p>
        </div>
        <nav aria-label="Liens" class="flex flex-col gap-2 text-sm text-muted">
          <NuxtLink to="/login" class="transition-colors hover:text-foreground">Se connecter</NuxtLink>
          <NuxtLink to="/meta" class="transition-colors hover:text-foreground">Méta de la communauté</NuxtLink>
          <NuxtLink to="/meta/heros" class="transition-colors hover:text-foreground">Tier list des héros</NuxtLink>
          <NuxtLink to="/meta/cartes" class="transition-colors hover:text-foreground">Meilleurs héros par carte</NuxtLink>
          <NuxtLink to="/en/meta" hreflang="en" lang="en" class="transition-colors hover:text-foreground">English</NuxtLink>
          <a
            href="https://github.com/aifedespaix/hots-stats/releases/latest"
            rel="noopener"
            class="transition-colors hover:text-foreground"
          >
            Télécharger le daemon Windows
          </a>
          <a href="#faq" class="transition-colors hover:text-foreground">Questions fréquentes</a>
        </nav>
      </div>
    </footer>
  </div>
</template>
