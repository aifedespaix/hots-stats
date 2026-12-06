<script setup lang="ts">
import { PUBLIC_ROLE_PAGES } from "~/utils/publicRoles";
import { publicPaths } from "~/utils/seo";

// Shared by every public (indexable) page: the landing, the /meta section and
// shared profiles. No account-scoped widget here -- the same HTML must render
// for an anonymous visitor and a crawler.
const { data: authData } = await useAuthUser();
const route = useRoute();

const navItems = [
  { to: publicPaths.meta, label: "Méta" },
  { to: publicPaths.heroes, label: "Héros" },
  { to: publicPaths.maps, label: "Cartes" },
];

function isActive(to: string) {
  if (to === publicPaths.meta) return route.path === to;
  return route.path === to || route.path.startsWith(`${to}/`);
}
</script>

<template>
  <div class="flex min-h-screen flex-col bg-background text-foreground font-body">
    <header class="sticky top-0 z-40 border-b border-border bg-surface/95 backdrop-blur">
      <div class="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <NuxtLink to="/" class="flex shrink-0 items-center gap-2.5">
          <img src="/favicon.svg" alt="" width="32" height="32" class="h-8 w-8">
          <span class="hidden font-heading text-lg font-semibold tracking-tight sm:inline">HotS Analytics</span>
        </NuxtLink>

        <nav aria-label="Navigation principale" class="flex items-center gap-1 text-sm">
          <NuxtLink
            v-for="item in navItems"
            :key="item.to"
            :to="item.to"
            :aria-current="isActive(item.to) ? 'page' : undefined"
            class="rounded-md px-2.5 py-1.5 transition-colors"
            :class="isActive(item.to) ? 'bg-brand/15 text-brand' : 'text-muted hover:text-foreground'"
          >
            {{ item.label }}
          </NuxtLink>
        </nav>

        <div class="flex shrink-0 items-center gap-2">
          <div class="hidden sm:block">
            <UiThemeSwitcher />
          </div>
          <UButton v-if="authData?.user" to="/dashboard" color="primary" size="sm" icon="i-heroicons-squares-2x2">
            <span class="hidden sm:inline">Mon dashboard</span>
          </UButton>
          <UButton v-else to="/login" color="primary" size="sm">Se connecter</UButton>
        </div>
      </div>
    </header>

    <main class="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 sm:py-10">
      <slot />
    </main>

    <footer class="border-t border-border bg-surface">
      <div class="mx-auto grid max-w-6xl gap-6 px-4 py-8 text-sm sm:grid-cols-3 sm:px-6">
        <div>
          <p class="font-heading font-semibold">HotS Analytics</p>
          <p class="mt-2 text-muted">
            Statistiques Heroes of the Storm calculées automatiquement à partir des replays de la communauté.
          </p>
        </div>
        <nav aria-label="Statistiques publiques">
          <p class="font-medium">Statistiques</p>
          <ul class="mt-2 space-y-1.5 text-muted">
            <li><NuxtLink :to="publicPaths.meta" class="hover:text-foreground">Méta de la communauté</NuxtLink></li>
            <li><NuxtLink :to="publicPaths.heroes" class="hover:text-foreground">Tier list et stats des héros</NuxtLink></li>
            <li><NuxtLink :to="publicPaths.maps" class="hover:text-foreground">Meilleurs héros par carte</NuxtLink></li>
            <li><NuxtLink :to="publicPaths.patches" class="hover:text-foreground">Talents modifiés par patch</NuxtLink></li>
            <li v-for="rolePage in PUBLIC_ROLE_PAGES" :key="rolePage.slug">
              <NuxtLink :to="publicPaths.role(rolePage.slug)" class="hover:text-foreground">Meilleurs {{ rolePage.plural }}</NuxtLink>
            </li>
          </ul>
        </nav>
        <div>
          <p class="font-medium">Ton compte</p>
          <ul class="mt-2 space-y-1.5 text-muted">
            <li><NuxtLink to="/login" class="hover:text-foreground">Connexion / inscription</NuxtLink></li>
          </ul>
          <p class="mt-4 text-xs text-muted">
            Site de fans non affilié à Blizzard Entertainment. Heroes of the Storm est une marque de Blizzard
            Entertainment, Inc.
          </p>
        </div>
      </div>
    </footer>
  </div>
</template>
