<script setup lang="ts">
import type { PublicMapListResponse, PublicMetaOverview } from "@hots-stats/shared-types";
import { publicPaths, websiteJsonLd } from "~/utils/seo";

// Public home page: what the app does, live community numbers, and many plain
// links into the /meta section -- both for visitors who want a taste of the
// data before signing up and for crawlers (internal linking).
const [{ data: overview }, { data: mapList }] = await Promise.all([
  usePublicApi<PublicMetaOverview>("/public/meta/overview"),
  usePublicApi<PublicMapListResponse>("/public/meta/maps"),
]);

const description =
  "Statistiques Heroes of the Storm automatiques : tes replays analysés, winrate par héros et par carte, talents, matchups et méta de la communauté. Gratuit.";

useSiteSeo({
  title: "Statistiques Heroes of the Storm à partir de tes replays",
  description,
  path: "/",
  image: "/og/index.png",
});
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(websiteJsonLd(siteUrl, description));

const features = [
  {
    icon: "i-heroicons-cloud-arrow-up",
    title: "Synchronisation automatique",
    text: "Un petit programme Windows surveille ton dossier de replays et envoie chaque nouvelle partie. Rien à faire après l'installation.",
  },
  {
    icon: "i-heroicons-fire",
    title: "Tes héros, tes cartes",
    text: "Winrate, KDA, dégâts et soins par héros et par carte, comparés à la moyenne de la communauté.",
  },
  {
    icon: "i-heroicons-sparkles",
    title: "Talents et builds",
    text: "Quels talents te font gagner ? Analyse tes builds, copie les codes de build et compare-les aux plus joués.",
  },
  {
    icon: "i-heroicons-bolt",
    title: "Live Draft",
    text: "Pendant la draft, retrouve l'historique des joueurs de ta partie et des conseils de pick en temps réel.",
  },
  {
    icon: "i-heroicons-arrow-trending-up",
    title: "Progression",
    text: "Suis ta forme, fixe-toi des objectifs et repère les points qui pèsent le plus sur tes défaites.",
  },
  {
    icon: "i-heroicons-users",
    title: "Joueurs croisés",
    text: "Retrouve tes coéquipiers et adversaires fréquents, ta synergie avec tes amis et vos face-à-face.",
  },
];

const faq = [
  {
    q: "HotS Analytics est-il gratuit ?",
    a: "Oui. Connecte-toi avec ton compte Google (ou Battle.net), installe le programme de synchronisation et tes statistiques se calculent toutes seules.",
  },
  {
    q: "D'où viennent les statistiques ?",
    a: "Des fichiers replay (.StormReplay) que Heroes of the Storm enregistre après chaque partie. Ils sont analysés sur ton PC puis envoyés à HotS Analytics.",
  },
  {
    q: "Mes données sont-elles publiques ?",
    a: "Non. Tes statistiques personnelles ne sont visibles que par toi, sauf si tu actives un profil public. Les pages Méta ne montrent que des agrégats anonymes de toutes les parties.",
  },
  {
    q: "Quels modes de jeu sont pris en compte ?",
    a: "Partie rapide, classée (draft, ligue des tempêtes), ARAM et parties personnalisées. Ton dashboard et les pages Méta se filtrent par mode de jeu.",
  },
];
</script>

<template>
  <div class="space-y-16">
    <section class="grid gap-8 lg:grid-cols-[3fr_2fr] lg:items-center">
      <div class="space-y-5">
        <h1 class="font-heading text-4xl font-semibold leading-tight tracking-tight sm:text-5xl">
          Tes statistiques <span class="text-brand">Heroes of the Storm</span>, calculées à partir de tes replays
        </h1>
        <p class="max-w-2xl text-lg text-muted">
          Winrate par héros et par carte, talents gagnants, matchups, progression et live draft. Gratuit, automatique, et
          comparé à toute la communauté.
        </p>
        <div class="flex flex-wrap gap-3">
          <UButton to="/login" size="lg" color="primary" icon="i-heroicons-arrow-right-on-rectangle">Commencer gratuitement</UButton>
          <UButton :to="publicPaths.meta" size="lg" color="neutral" variant="soft" icon="i-heroicons-chart-bar">
            Voir la méta sans compte
          </UButton>
        </div>
      </div>
      <div v-if="overview" class="grid grid-cols-2 gap-3">
        <UiStatTile label="Parties analysées" :value="overview.totalMatches.toLocaleString('fr-FR')" />
        <UiStatTile label="Joueurs rencontrés" :value="overview.totalPlayers.toLocaleString('fr-FR')" />
        <UiStatTile label="Héros joués" :value="String(overview.heroesPlayed)" />
        <UiStatTile
          label="Dernier patch"
          :value="overview.latestGameVersion ? patchLabel(overview.latestGameVersion) : '-'"
        />
      </div>
    </section>

    <section aria-labelledby="features-title">
      <h2 id="features-title" class="font-heading text-2xl font-semibold">Ce que HotS Analytics fait pour toi</h2>
      <ul class="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="feature in features" :key="feature.title" class="rounded-lg border border-border bg-surface p-5">
          <UIcon :name="feature.icon" class="h-6 w-6 text-brand" />
          <h3 class="mt-3 font-heading font-medium">{{ feature.title }}</h3>
          <p class="mt-1 text-sm text-muted">{{ feature.text }}</p>
        </li>
      </ul>
    </section>

    <section v-if="overview && overview.mostPlayed.length > 0" aria-labelledby="meta-title" class="space-y-4">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 id="meta-title" class="font-heading text-2xl font-semibold">La méta en ce moment</h2>
          <p class="mt-1 text-sm text-muted">Les héros les plus joués par la communauté, accessibles sans compte.</p>
        </div>
        <UiArrowLink :to="publicPaths.heroes">Tier list complète</UiArrowLink>
      </div>
      <ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <li v-for="hero in overview.mostPlayed" :key="hero.heroId">
          <NuxtLink :to="publicPaths.hero(hero.heroId)" class="flex items-center gap-3 rounded-lg border border-border bg-surface p-3 hover:border-brand">
            <HeroesHeroAvatar :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="36" />
            <span class="min-w-0">
              <span class="block truncate font-medium">{{ hero.heroName }}</span>
              <span class="block text-xs text-muted">{{ formatPercent(hero.winrate) }} de victoires</span>
            </span>
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section v-if="mapList && mapList.maps.length > 0" aria-labelledby="maps-title" class="space-y-4">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <h2 id="maps-title" class="font-heading text-2xl font-semibold">Meilleurs héros par carte</h2>
        <UiArrowLink :to="publicPaths.maps">Toutes les cartes</UiArrowLink>
      </div>
      <ul class="flex flex-wrap gap-2 text-sm">
        <li v-for="map in mapList.maps" :key="map.mapId">
          <NuxtLink :to="publicPaths.map(map.mapId)" class="inline-block rounded-full border border-border bg-surface px-3 py-1 hover:border-brand">
            {{ map.mapName }}
          </NuxtLink>
        </li>
      </ul>
    </section>

    <section aria-labelledby="how-title">
      <h2 id="how-title" class="font-heading text-2xl font-semibold">Comment ça marche</h2>
      <ol class="mt-5 grid gap-4 sm:grid-cols-3">
        <li class="rounded-lg border border-border bg-surface p-5">
          <p class="font-mono text-sm text-brand">1</p>
          <h3 class="mt-1 font-heading font-medium">Connecte-toi</h3>
          <p class="mt-1 text-sm text-muted">Avec ton compte Google (ou Battle.net), en un clic.</p>
        </li>
        <li class="rounded-lg border border-border bg-surface p-5">
          <p class="font-mono text-sm text-brand">2</p>
          <h3 class="mt-1 font-heading font-medium">Installe le daemon</h3>
          <p class="mt-1 text-sm text-muted">Il envoie tes anciennes parties, puis chaque nouvelle automatiquement.</p>
        </li>
        <li class="rounded-lg border border-border bg-surface p-5">
          <p class="font-mono text-sm text-brand">3</p>
          <h3 class="mt-1 font-heading font-medium">Progresse</h3>
          <p class="mt-1 text-sm text-muted">Tes stats, tes talents et tes axes de progression, mis à jour après chaque partie.</p>
        </li>
      </ol>
    </section>

    <section aria-labelledby="faq-title">
      <h2 id="faq-title" class="font-heading text-2xl font-semibold">Questions fréquentes</h2>
      <div class="mt-5 space-y-3">
        <details v-for="item in faq" :key="item.q" class="rounded-lg border border-border bg-surface p-4" open>
          <summary class="cursor-pointer font-medium">{{ item.q }}</summary>
          <p class="mt-2 text-sm text-muted">{{ item.a }}</p>
        </details>
      </div>
    </section>

    <MetaSignupCta />
  </div>
</template>
