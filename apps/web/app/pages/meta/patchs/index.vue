<script setup lang="ts">
import { breadcrumbJsonLd, publicPaths } from "~/utils/seo";

definePageMeta({ layout: "public" });

const { data } = await useTalentChanges("index", (file) => ({
  trackedSince: patchLabel(file.trackedSince),
  patches: file.patches.map((p) => ({
    patch: p.patch,
    talentCount: p.talentCount,
    heroes: p.heroes.map((h) => ({ slug: h.heroSlug, name: h.heroName.fr })),
  })),
}));
if (!data.value) throw createError({ statusCode: 503, statusMessage: "Données indisponibles", fatal: true });

const latest = computed(() => data.value!.patches[0]);

useSiteSeo({
  title: "Patchs HotS : talents modifiés à chaque mise à jour",
  description: () =>
    `Les talents de Heroes of the Storm modifiés à chaque patch depuis le ${data.value!.trackedSince}${latest.value ? `, jusqu'au patch ${latest.value.patch} (${latest.value.talentCount} talents)` : ""}, héros par héros, avec leur description en français.`,
  path: publicPaths.patches,
  image: "/og/meta-index.png",
});
const siteUrl = useRuntimeConfig().public.siteUrl as string;
useJsonLd(
  breadcrumbJsonLd(siteUrl, [
    { name: "Méta", path: publicPaths.meta },
    { name: "Patchs", path: publicPaths.patches },
  ]),
);
</script>

<template>
  <div v-if="data" class="space-y-6">
    <header class="space-y-3">
      <nav aria-label="Fil d'Ariane" class="text-xs text-muted">
        <NuxtLink :to="publicPaths.meta" class="hover:text-foreground">Méta</NuxtLink> / Patchs
      </nav>
      <h1 class="font-heading text-3xl font-semibold tracking-tight">Talents modifiés à chaque patch</h1>
      <p class="max-w-3xl text-muted">
        Pour chaque mise à jour de Heroes of the Storm depuis le patch {{ data.trackedSince }}, les talents dont c'est la
        dernière modification (texte, valeurs, temps de recharge ou position dans le palier). Un talent retouché plusieurs
        fois n'apparaît qu'au patch de sa dernière modification.
      </p>
    </header>

    <ol class="space-y-3">
      <li v-for="patch in data.patches" :key="patch.patch">
        <NuxtLink
          :to="publicPaths.patch(patch.patch)"
          class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 hover:border-brand"
        >
          <span>
            <span class="block font-heading text-lg font-medium">Patch {{ patch.patch }}</span>
            <span class="block text-sm text-muted">
              {{ patch.talentCount }} talent{{ patch.talentCount > 1 ? "s" : "" }} ·
              {{ patch.heroes.map((h) => h.name).slice(0, 6).join(", ") }}<template v-if="patch.heroes.length > 6"> et {{ patch.heroes.length - 6 }} autres</template>
            </span>
          </span>
          <span class="flex -space-x-2">
            <template v-for="hero in patch.heroes.slice(0, 8)" :key="hero.name">
              <HeroesHeroAvatar v-if="hero.slug" :hero-id="hero.slug" :name="hero.name" :size="32" class="ring-2 ring-surface" />
            </template>
          </span>
        </NuxtLink>
      </li>
    </ol>

    <MetaSignupCta
      title="Tes talents sont-ils encore à jour ?"
      text="Une fois connecté, chaque partie signale les talents modifiés depuis qu'elle a été jouée, et l'analyseur de talents te dit lesquels te font gagner."
    />
  </div>
</template>
