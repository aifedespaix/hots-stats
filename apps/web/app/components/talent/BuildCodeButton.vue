<script setup lang="ts">
const tr = useT();
/**
 * Copies a build as the game's talent build code (`[T1321231,Stitches]`):
 * pasted in the in-game chat, it becomes a link that pre-selects the talents.
 */
const props = withDefaults(
  defineProps<{
    heroName: string;
    picks: { tier: number; talentId: string }[];
    /** Version of the game the build comes from, to warn when positions may have moved since. */
    gameVersion?: string | null;
    label?: string;
    size?: "xs" | "sm" | "md";
  }>(),
  { gameVersion: null, label: "", size: "xs" },
);

const { file } = useHeroTalents(() => props.heroName);
const toast = useToast();

const build = computed(() => (file.value && props.picks.length > 0 ? encodeTalentBuild(file.value, props.picks) : null));
const changedSinceGame = computed(() => {
  if (!file.value) return false;
  return props.picks.some((pick) => {
    const status = talentVersionStatus(findTalent(file.value, pick.talentId), props.gameVersion, file.value!);
    return status.kind === "changed" || status.kind === "retired";
  });
});
const title = computed(() => {
  if (!build.value) return tr("Code de build indisponible pour ce héros");
  const base = tr("Copier {code} -- à coller dans le chat du jeu", { code: build.value.code });
  if (!build.value.complete) return `${base}${tr(". Attention : un talent n'existe plus, son palier est laissé vide.")}`;
  if (changedSinceGame.value) return `${base}${tr(". Attention : des talents ont changé depuis cette partie.")}`;
  return base;
});

async function copy() {
  if (!build.value) return;
  try {
    await navigator.clipboard.writeText(build.value.code);
    const warning = !build.value.complete
      ? tr(" Un talent retiré a été laissé vide.")
      : changedSinceGame.value
        ? tr(" Des talents ont changé depuis cette partie : le code suit leurs positions actuelles.")
        : "";
    toast.add({
      title: tr("Build copié"),
      description: `${tr("{code} -- colle-le dans le chat de Heroes et clique dessus pour le charger.", { code: build.value.code })}${warning}`,
      color: warning ? "warning" : "success",
      icon: "i-heroicons-clipboard-document-check",
    });
  } catch {
    toast.add({ title: tr("Copie impossible"), description: build.value.code, color: "error" });
  }
}
</script>

<template>
  <UButton
    :size="size"
    color="neutral"
    variant="ghost"
    :icon="build && (!build.complete || changedSinceGame) ? 'i-heroicons-exclamation-triangle' : 'i-heroicons-clipboard-document'"
    :disabled="!build"
    :title="title"
    :aria-label="title"
    @click.stop="copy"
  >
    <span v-if="label">{{ label }}</span>
  </UButton>
</template>
