<script setup lang="ts">
import { PUBLIC_META_MIN_GAMES, type PublicHeroListResponse } from "@hots-stats/shared-types";
import { PUBLIC_ROLE_PAGES } from "~/utils/publicRoles";

definePageMeta({ layout: "public" });

const { t, paths, locale, number, role: roleName } = usePublicI18n();
const mode = usePublicMode();
const { data, error } = await usePublicApi<PublicHeroListResponse>("/public/meta/heroes", {
  query: () => ({ mode: mode.value }),
});
if (error.value && !data.value) {
  throw createError({ statusCode: 503, statusMessage: t.value.errors.unavailable, fatal: true });
}

const search = ref("");
const role = ref<string>("all");
const roles = computed(() => {
  const set = new Set((data.value?.heroes ?? []).map((hero) => hero.heroRole).filter((r): r is string => !!r));
  return [...set].sort((a, b) => roleName(a).localeCompare(roleName(b)));
});
const roleItems = computed(() => [
  { label: t.value.heroes.allRoles, value: "all" },
  ...roles.value.map((r) => ({ label: roleName(r), value: r })),
]);
const filtered = computed(() => {
  const term = search.value.trim().toLowerCase();
  return (data.value?.heroes ?? []).filter(
    (hero) =>
      (role.value === "all" || hero.heroRole === role.value) && (!term || hero.heroName.toLowerCase().includes(term)),
  );
});

useSiteSeo({
  title: () => t.value.heroes.title,
  description: () => t.value.heroes.description(data.value?.totalMatches ?? 0),
  path: () => paths.value.heroes,
  image: "/og/meta-heros-index.png",
});
</script>

<template>
  <div v-if="data" class="space-y-6">
    <header class="space-y-3">
      <MetaBreadcrumbs
        :items="[
          { name: t.crumbs.meta, path: paths.meta },
          { name: t.crumbs.heroes, path: paths.heroes },
        ]"
      />
      <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ t.heroes.h1 }}</h1>
      <p class="max-w-3xl text-muted">{{ t.heroes.intro(number(data.totalMatches), PUBLIC_META_MIN_GAMES) }}</p>
      <nav :aria-label="t.heroes.rolesNav" class="flex flex-wrap gap-2 text-sm">
        <NuxtLink
          v-for="rolePage in PUBLIC_ROLE_PAGES"
          :key="rolePage.role"
          :to="paths.role(rolePage)"
          class="rounded-full border border-border px-3 py-1 text-muted transition-colors hover:border-brand hover:text-foreground"
        >
          {{ t.layout.bestRole(rolePage.plural[locale]) }}
        </NuxtLink>
      </nav>
      <MetaModeTabs />
    </header>

    <div class="flex flex-wrap items-center gap-3">
      <UInput v-model="search" icon="i-heroicons-magnifying-glass" :placeholder="t.heroes.search" :aria-label="t.heroes.search" class="w-full sm:w-64" />
      <USelect v-model="role" :items="roleItems" :aria-label="t.heroes.filterRole" class="w-full sm:w-56" />
    </div>

    <MetaHeroTable :heroes="filtered" />

    <MetaSignupCta :title="t.heroes.ctaTitle" :text="t.heroes.ctaText" />
  </div>
</template>
