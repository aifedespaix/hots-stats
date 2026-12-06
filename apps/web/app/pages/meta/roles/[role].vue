<script setup lang="ts">
import { PUBLIC_META_MIN_GAMES, type PublicHeroListResponse, type PublicHeroStats } from "@hots-stats/shared-types";
import { PUBLIC_ROLE_PAGES, rolePageBySlug } from "~/utils/publicRoles";

definePageMeta({ layout: "public" });

const route = useRoute();
const { t, paths, locale } = usePublicI18n();
const page = rolePageBySlug(route.params.role as string, locale.value);
if (!page) throw createError({ statusCode: 404, statusMessage: t.value.errors.role, fatal: true });

const mode = usePublicMode();
const { data } = await usePublicApi<PublicHeroListResponse>("/public/meta/heroes", {
  query: () => ({ mode: mode.value }),
});
if (!data.value) throw createError({ statusCode: 503, statusMessage: t.value.errors.unavailable, fatal: true });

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

const plural = computed(() => page.plural[locale.value]);
const label = computed(() => page.label[locale.value]);
useSiteSeo({
  title: () => t.value.role.title(plural.value, label.value),
  description: () =>
    t.value.role.description(
      plural.value,
      best.value.map((h) => h.heroName),
      heroes.value.length,
    ),
  path: () => paths.value.role(page),
  image: "/og/meta-heros-index.png",
});
</script>

<template>
  <div class="space-y-8">
    <header class="space-y-3">
      <MetaBreadcrumbs
        :items="[
          { name: t.crumbs.heroes, path: paths.heroes },
          { name: label, path: paths.role(page!) },
        ]"
      />
      <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ t.role.h1(plural) }}</h1>
      <p class="max-w-3xl text-muted">{{ page!.intro[locale] }}</p>
      <nav :aria-label="t.role.otherRoles" class="flex flex-wrap gap-2 text-sm">
        <NuxtLink
          v-for="other in PUBLIC_ROLE_PAGES"
          :key="other.role"
          :to="paths.role(other)"
          :aria-current="other.role === page!.role ? 'page' : undefined"
          class="rounded-full border px-3 py-1 transition-colors"
          :class="other.role === page!.role ? 'border-brand bg-brand/15 text-brand' : 'border-border text-muted hover:text-foreground'"
        >
          {{ other.label[locale] }}
        </NuxtLink>
      </nav>
      <MetaModeTabs />
    </header>

    <section aria-labelledby="best-title">
      <h2 id="best-title" class="font-heading text-xl font-medium">{{ t.role.podium }}</h2>
      <ol v-if="best.length > 0" class="mt-3 grid gap-3 sm:grid-cols-3">
        <li v-for="(hero, index) in best" :key="hero.heroId">
          <NuxtLink :to="paths.hero(hero.heroId)" class="flex items-center gap-3 rounded-lg border border-border bg-surface p-4 hover:border-brand">
            <span class="font-mono text-lg text-muted">{{ index + 1 }}</span>
            <HeroesHeroAvatar decorative :hero-id="hero.heroId" :name="hero.heroName" :role="hero.heroRole" :size="40" />
            <span class="min-w-0">
              <span class="block truncate font-medium">{{ hero.heroName }}</span>
              <span class="block text-xs text-muted">
                <span :class="TONE_TEXT_CLASS[winrateTone(hero.winrate)]">{{ formatPercent(hero.winrate) }}</span>
                {{ t.role.onGames(hero.gamesPlayed) }}
              </span>
            </span>
          </NuxtLink>
        </li>
      </ol>
      <p v-else class="mt-3 rounded-lg border border-border bg-surface p-4 text-sm text-muted">
        {{ t.role.notEnough(PUBLIC_META_MIN_GAMES) }}
      </p>
      <p v-if="mostPlayed" class="mt-3 text-sm text-muted">
        {{ t.role.popular(roleGames, label) }}
        <NuxtLink :to="paths.hero(mostPlayed.heroId)" class="text-brand hover:underline">{{ mostPlayed.heroName }}</NuxtLink>
        {{ t.role.popularShare(formatPercent(mostPlayed.pickRate)) }}
      </p>
    </section>

    <section aria-labelledby="all-title">
      <h2 id="all-title" class="mb-3 font-heading text-xl font-medium">{{ t.role.all(plural) }}</h2>
      <MetaHeroTable :heroes="heroes" />
    </section>

    <MetaSignupCta :title="t.role.ctaTitle(label)" :text="t.role.ctaText" />
  </div>
</template>
