<script setup lang="ts">
import { PUBLIC_META_MIN_GAMES, type PublicHeroListResponse, type PublicHeroStats } from "@hots-stats/shared-types";
import { PUBLIC_ROLE_PAGES, rolePageBySlug } from "~/utils/publicRoles";
import { breadcrumbJsonLd, publicPaths } from "~/utils/seo";

definePageMeta({ layout: "public" });

const route = useRoute();
const page = rolePageBySlug(route.params.role as string);
if (!page) throw createError({ statusCode: 404, statusMessage: "Rôle introuvable", fatal: true });

const mode = usePublicMode();
const { data } = await usePublicApi<PublicHeroListResponse>("/public/meta/heroes", {
  query: () => ({ mode: mode.value }),
});
if (!data.value) throw createError({ statusCode: 503, statusMessage: "Statistiques indisponibles", fatal: true });

const heroes = computed(() => data.value!.heroes.filter((hero) => hero.heroRole === page.role));
const best = computed(() =>
  heroes.value
    .filter((hero) => hero.gamesPlayed >= PUBLIC_META_MIN_GAMES)
    .sort((a, b) => wilsonLowerBound(b.wins, b.gamesPlayed) - wilsonLowerBound(a.wins, a.gamesPlayed))
    .slice(0, 3),
);
const mostPlayed = computed<PublicHeroStats | undefined>(
  () => [...heroes.value].sort((a, b) => b.gamesPlayed - a.gamesPlayed).find((hero) => hero.gamesPlayed > 0),
);
const roleGames = computed(() => heroes.value.reduce((sum, hero) => sum + hero.gamesPlayed, 0));

const title = `Meilleurs ${page.plural} de Heroes of the Storm`;
useSiteSeo({
  title: `Meilleurs ${page.plural} HotS : tier list ${formatHeroRole(page.role).toLowerCase()}`,
  description: () =>
    best.value.length > 0
      ? `Les meilleurs ${page.plural} de Heroes of the Storm en ce moment : ${best.value.map((h) => h.heroName).join(", ")}. Winrate, popularité et KDA des ${heroes.value.length} ${page.plural}, d'après les parties de la communauté.`
      : `Tier list des ${page.plural} de Heroes of the Storm : winrate, popularité et KDA de chacun des ${heroes.value.length} ${page.plural}, d'après les parties de la communauté.`,
  path: publicPaths.role(page.slug),
  image: "/og/meta-heros-index.png",
});
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(
  breadcrumbJsonLd(siteUrl, [
    { name: "Accueil", path: "/" },
    { name: "Héros", path: publicPaths.heroes },
    { name: formatHeroRole(page.role), path: publicPaths.role(page.slug) },
  ]),
);
</script>

<template>
  <div class="space-y-8">
    <header class="space-y-3">
      <nav aria-label="Fil d'Ariane" class="text-xs text-muted">
        <NuxtLink to="/" class="hover:text-foreground">Accueil</NuxtLink> /
        <NuxtLink :to="publicPaths.heroes" class="hover:text-foreground">Héros</NuxtLink> / {{ formatHeroRole(page!.role) }}
      </nav>
      <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ title }}</h1>
      <p class="max-w-3xl text-muted">{{ page!.intro }}</p>
      <nav aria-label="Autres rôles" class="flex flex-wrap gap-2 text-sm">
        <NuxtLink
          v-for="other in PUBLIC_ROLE_PAGES"
          :key="other.slug"
          :to="publicPaths.role(other.slug)"
          :aria-current="other.slug === page!.slug ? 'page' : undefined"
          class="rounded-full border px-3 py-1 transition-colors"
          :class="other.slug === page!.slug ? 'border-brand bg-brand/15 text-brand' : 'border-border text-muted hover:text-foreground'"
        >
          {{ formatHeroRole(other.role) }}
        </NuxtLink>
      </nav>
      <MetaModeTabs />
    </header>

    <section aria-labelledby="best-title">
      <h2 id="best-title" class="font-heading text-xl font-medium">Le podium du moment</h2>
      <ol v-if="best.length > 0" class="mt-3 grid gap-3 sm:grid-cols-3">
        <li v-for="(hero, index) in best" :key="hero.heroId">
          <NuxtLink :to="publicPaths.hero(hero.heroId)" class="flex items-center gap-3 rounded-lg border border-border bg-surface p-4 hover:border-brand">
            <span class="font-mono text-lg text-muted">{{ index + 1 }}</span>
            <HeroesHeroAvatar :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="40" />
            <span class="min-w-0">
              <span class="block truncate font-medium">{{ hero.heroName }}</span>
              <span class="block text-xs text-muted">
                <span :class="TONE_TEXT_CLASS[winrateTone(hero.winrate)]">{{ formatPercent(hero.winrate) }}</span>
                sur {{ hero.gamesPlayed }} parties
              </span>
            </span>
          </NuxtLink>
        </li>
      </ol>
      <p v-else class="mt-3 rounded-lg border border-border bg-surface p-4 text-sm text-muted">
        Pas encore assez de parties : un héros doit en compter au moins {{ PUBLIC_META_MIN_GAMES }} pour être classé.
      </p>
      <p v-if="mostPlayed" class="mt-3 text-sm text-muted">
        {{ roleGames }} parties jouées avec un {{ formatHeroRole(page!.role).toLowerCase() }} ; le plus populaire est
        <NuxtLink :to="publicPaths.hero(mostPlayed.heroId)" class="text-brand hover:underline">{{ mostPlayed.heroName }}</NuxtLink>
        ({{ formatPercent(mostPlayed.pickRate) }} des parties).
      </p>
    </section>

    <section aria-labelledby="all-title">
      <h2 id="all-title" class="mb-3 font-heading text-xl font-medium">Tous les {{ page!.plural }}</h2>
      <MetaHeroTable :heroes="heroes" />
    </section>

    <MetaSignupCta
      :title="`Quel ${formatHeroRole(page!.role).toLowerCase()} te réussit le mieux ?`"
      text="Connecte-toi pour voir ton winrate sur chacun de ces héros, comparé à la communauté, et tes talents gagnants."
    />
  </div>
</template>
