<script setup lang="ts">
import { PUBLIC_ROLE_PAGES } from "~/utils/publicRoles";
import { publicPathsFor } from "~/utils/publicI18n";

// Shared by every public (indexable) page: the /meta section (French and
// English) and shared profiles. No account-scoped widget here -- the same HTML
// must render for an anonymous visitor and a crawler.
const { data: authData } = await useAuthUser();
const route = useRoute();
const { locale, t, paths, alternatePath } = usePublicI18n();

useHead({ htmlAttrs: { lang: locale } });

// English pages show talents in English; French pages go back to the visitor's
// own choice (cookie). Only the in-memory state changes, never the cookie.
const { language: talentLanguage } = useTalentLanguage();
const talentCookie = useCookie<string>("talent-lang");
watch(
  locale,
  (value) => {
    if (value === "en") talentLanguage.value = "en";
    else talentLanguage.value = talentCookie.value === "en" || talentCookie.value === "both" ? talentCookie.value : "fr";
  },
  { immediate: true },
);

const navItems = computed(() => [
  { to: paths.value.meta, label: t.value.layout.nav.meta },
  { to: paths.value.heroes, label: t.value.layout.nav.heroes },
  { to: paths.value.maps, label: t.value.layout.nav.maps },
]);

const otherLocale = computed(() => (locale.value === "en" ? "fr" : "en"));
/** The same page in the other language (the /meta home of that language for a French-only page). */
const switchTo = computed(() => {
  const target = alternatePath(otherLocale.value);
  if (!target) return publicPathsFor(otherLocale.value).meta;
  const query = route.query.mode ? `?mode=${encodeURIComponent(String(route.query.mode))}` : "";
  return `${target}${query}`;
});

function isActive(to: string) {
  if (to === paths.value.meta) return route.path === to;
  return route.path === to || route.path.startsWith(`${to}/`);
}
</script>

<template>
  <div class="flex min-h-screen flex-col bg-background text-foreground font-body">
    <header class="sticky top-0 z-40 border-b border-border bg-surface/95 backdrop-blur">
      <div class="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <NuxtLink :to="paths.home ?? paths.meta" class="flex shrink-0 items-center gap-2.5" aria-label="HotS Analytics">
          <img src="/favicon.svg" alt="" width="32" height="32" class="h-8 w-8">
          <span class="hidden font-heading text-lg font-semibold tracking-tight sm:inline">HotS Analytics</span>
        </NuxtLink>

        <nav :aria-label="t.layout.mainNav" class="flex items-center gap-1 text-sm">
          <NuxtLink
            v-for="item in navItems"
            :key="item.to"
            :to="item.to"
            :aria-current="isActive(item.to) ? 'page' : undefined"
            class="rounded-md px-2.5 py-1.5 transition-colors"
            :class="isActive(item.to) ? 'bg-brand/20 font-medium text-foreground' : 'text-muted hover:text-foreground'"
          >
            {{ item.label }}
          </NuxtLink>
        </nav>

        <div class="flex shrink-0 items-center gap-2">
          <NuxtLink
            :to="switchTo"
            :hreflang="otherLocale"
            :lang="otherLocale"
            :title="t.lang.switchLabel"
            class="rounded-md border border-border px-2 py-1 text-xs font-semibold uppercase text-muted transition-colors hover:text-foreground"
          >
            {{ otherLocale }}<span class="sr-only"> - {{ t.lang.switchLabel }}</span>
          </NuxtLink>
          <div class="hidden sm:block">
            <UiThemeSwitcher />
          </div>
          <UButton v-if="authData?.user" to="/dashboard" color="primary" size="sm" icon="i-heroicons-squares-2x2">
            <span class="hidden sm:inline">{{ t.layout.dashboard }}</span>
          </UButton>
          <UButton v-else to="/login" color="primary" size="sm">{{ t.layout.signIn }}</UButton>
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
          <p class="mt-2 text-muted">{{ t.layout.tagline }}</p>
        </div>
        <nav :aria-label="t.layout.statsTitle">
          <p class="font-medium">{{ t.layout.statsTitle }}</p>
          <ul class="mt-2 space-y-1.5 text-muted">
            <li><NuxtLink :to="paths.meta" class="hover:text-foreground">{{ t.layout.footerMeta }}</NuxtLink></li>
            <li><NuxtLink :to="paths.heroes" class="hover:text-foreground">{{ t.layout.footerHeroes }}</NuxtLink></li>
            <li><NuxtLink :to="paths.maps" class="hover:text-foreground">{{ t.layout.footerMaps }}</NuxtLink></li>
            <li><NuxtLink :to="paths.patches" class="hover:text-foreground">{{ t.layout.footerPatches }}</NuxtLink></li>
            <li v-for="rolePage in PUBLIC_ROLE_PAGES" :key="rolePage.role">
              <NuxtLink :to="paths.role(rolePage)" class="hover:text-foreground">{{ t.layout.bestRole(rolePage.plural[locale]) }}</NuxtLink>
            </li>
          </ul>
        </nav>
        <div>
          <p class="font-medium">{{ t.layout.accountTitle }}</p>
          <ul class="mt-2 space-y-1.5 text-muted">
            <li><NuxtLink to="/login" class="hover:text-foreground">{{ t.layout.signUp }}</NuxtLink></li>
            <li>
              <NuxtLink :to="switchTo" :hreflang="otherLocale" :lang="otherLocale" class="hover:text-foreground">{{ t.lang.switchTo }}</NuxtLink>
            </li>
          </ul>
          <p class="mt-4 text-xs text-muted">{{ t.layout.disclaimer }}</p>
        </div>
      </div>
    </footer>
  </div>
</template>
