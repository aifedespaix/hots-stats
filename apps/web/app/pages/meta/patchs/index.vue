<script setup lang="ts">
definePageMeta({ layout: "public" });

const { t, paths, locale } = usePublicI18n();
const { data } = await useTalentChanges("index", (file) => ({
  trackedSince: patchLabel(file.trackedSince),
  patches: file.patches.map((p) => ({
    patch: p.patch,
    talentCount: p.talentCount,
    heroes: p.heroes.map((h) => ({ slug: h.heroSlug, name: h.heroName })),
  })),
}));
if (!data.value) throw createError({ statusCode: 503, statusMessage: t.value.errors.unavailable, fatal: true });

const latest = computed(() => data.value!.patches[0]);

useSiteSeo({
  title: () => t.value.patches.title,
  description: () => t.value.patches.description(data.value!.trackedSince, latest.value?.patch ?? null, latest.value?.talentCount ?? 0),
  path: () => paths.value.patches,
  image: "/og/meta-index.png",
});
</script>

<template>
  <div v-if="data" class="space-y-6">
    <header class="space-y-3">
      <MetaBreadcrumbs
        :items="[
          { name: t.crumbs.meta, path: paths.meta },
          { name: t.crumbs.patches, path: paths.patches },
        ]"
      />
      <h1 class="font-heading text-3xl font-semibold tracking-tight">{{ t.patches.h1 }}</h1>
      <p class="max-w-3xl text-muted">{{ t.patches.intro(data.trackedSince) }}</p>
    </header>

    <ol class="space-y-3">
      <li v-for="patch in data.patches" :key="patch.patch">
        <NuxtLink
          :to="paths.patch(patch.patch)"
          class="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-4 hover:border-brand"
        >
          <span>
            <span class="block font-heading text-lg font-medium">{{ t.patches.patch(patch.patch) }}</span>
            <span class="block text-sm text-muted">
              {{ t.patches.talents(patch.talentCount) }} ·
              {{ patch.heroes.map((h) => h.name[locale]).slice(0, 6).join(", ") }}<template v-if="patch.heroes.length > 6">{{ t.patches.andOthers(patch.heroes.length - 6) }}</template>
            </span>
          </span>
          <span class="flex -space-x-2">
            <template v-for="hero in patch.heroes.slice(0, 8)" :key="hero.name.en">
              <HeroesHeroAvatar v-if="hero.slug" :hero-id="hero.slug" :name="hero.name[locale]" :size="32" class="ring-2 ring-surface" />
            </template>
          </span>
        </NuxtLink>
      </li>
    </ol>

    <MetaSignupCta :title="t.patches.ctaTitle" :text="t.patches.ctaText" />
  </div>
</template>
