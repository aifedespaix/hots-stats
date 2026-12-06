<script setup lang="ts">
import { PUBLIC_META_MIN_GAMES, type PublicHeroListResponse } from "@hots-stats/shared-types";
import { PUBLIC_ROLE_PAGES } from "~/utils/publicRoles";
import { breadcrumbJsonLd, publicPaths } from "~/utils/seo";

definePageMeta({ layout: "public" });

const mode = usePublicMode();
const { data, error } = await usePublicApi<PublicHeroListResponse>("/public/meta/heroes", {
  query: () => ({ mode: mode.value }),
});
if (error.value && !data.value) {
  throw createError({ statusCode: 503, statusMessage: "Statistiques indisponibles", fatal: true });
}

const search = ref("");
const role = ref<string>("all");
const roles = computed(() => {
  const set = new Set((data.value?.heroes ?? []).map((hero) => hero.heroRole).filter((r): r is string => !!r));
  return [...set].sort((a, b) => formatHeroRole(a).localeCompare(formatHeroRole(b)));
});
const filtered = computed(() => {
  const term = search.value.trim().toLowerCase();
  return (data.value?.heroes ?? []).filter(
    (hero) =>
      (role.value === "all" || hero.heroRole === role.value) && (!term || hero.heroName.toLowerCase().includes(term)),
  );
});

useSiteSeo({
  title: "Tier list HotS : winrate et popularité de tous les héros",
  description: () =>
    `Tier list Heroes of the Storm basée sur ${data.value?.totalMatches ?? 0} parties réelles : winrate, taux de sélection, KDA et participation aux kills de chaque héros, par mode de jeu.`,
  path: publicPaths.heroes,
  image: "/og/meta-heros-index.png",
});
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(
  breadcrumbJsonLd(siteUrl, [
    { name: "Accueil", path: "/" },
    { name: "Méta", path: publicPaths.meta },
    { name: "Héros", path: publicPaths.heroes },
  ]),
);
</script>

<template>
  <div v-if="data" class="space-y-6">
    <header class="space-y-3">
      <nav aria-label="Fil d'Ariane" class="text-xs text-muted">
        <NuxtLink to="/" class="hover:text-foreground">Accueil</NuxtLink> /
        <NuxtLink :to="publicPaths.meta" class="hover:text-foreground">Méta</NuxtLink> / Héros
      </nav>
      <h1 class="font-heading text-3xl font-semibold tracking-tight">Tier list des héros de Heroes of the Storm</h1>
      <p class="max-w-3xl text-muted">
        Winrate, popularité (part des parties où le héros est joué), KDA et participation aux kills, sur
        <strong class="text-foreground">{{ data.totalMatches.toLocaleString("fr-FR") }} parties</strong>
        de la communauté. Un astérisque signale un échantillon de moins de {{ PUBLIC_META_MIN_GAMES }} parties.
      </p>
      <nav aria-label="Meilleurs héros par rôle" class="flex flex-wrap gap-2 text-sm">
        <NuxtLink
          v-for="rolePage in PUBLIC_ROLE_PAGES"
          :key="rolePage.slug"
          :to="publicPaths.role(rolePage.slug)"
          class="rounded-full border border-border px-3 py-1 text-muted transition-colors hover:border-brand hover:text-foreground"
        >
          Meilleurs {{ rolePage.plural }}
        </NuxtLink>
      </nav>
      <MetaModeTabs />
    </header>

    <div class="flex flex-wrap items-center gap-3">
      <UInput v-model="search" icon="i-heroicons-magnifying-glass" placeholder="Rechercher un héros" aria-label="Rechercher un héros" class="w-full sm:w-64" />
      <USelect
        v-model="role"
        :items="[{ label: 'Tous les rôles', value: 'all' }, ...roles.map((r) => ({ label: formatHeroRole(r), value: r }))]"
        aria-label="Filtrer par rôle"
        class="w-full sm:w-56"
      />
    </div>

    <MetaHeroTable :heroes="filtered" />

    <MetaSignupCta
      title="Compare-toi à la communauté"
      text="Une fois connecté, chaque héros affiche ton propre winrate face à celui de la communauté, tes meilleurs talents et tes pires matchups."
    />
  </div>
</template>
