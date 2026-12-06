<script setup lang="ts">
// Public landing page. Prerendered at build time (routeRules in nuxt.config.ts), so
// nothing here may depend on the visitor's session: the "already signed in" hop to
// the dashboard happens in the browser after hydration, never during the render.
import { publicPaths } from "~/utils/seo";

definePageMeta({ layout: "landing" });

const config = useRuntimeConfig();


const title = "Statistiques Heroes of the Storm : analyse tes replays";
const description =
  "HotS Analytics lit tes replays Heroes of the Storm et en tire ton winrate, la chronologie de chaque partie, des heatmaps sur la carte et ce qui sépare tes victoires de tes défaites.";

const metaCards = [
  {
    to: publicPaths.heroes,
    icon: "i-heroicons-fire",
    title: "Tier list des héros",
    text: "Winrate, popularité et KDA de chaque héros, par mode de jeu, et tous leurs talents expliqués en français.",
  },
  {
    to: publicPaths.maps,
    icon: "i-heroicons-map",
    title: "Meilleurs héros par carte",
    text: "Les héros qui gagnent le plus sur chaque champ de bataille en partie classée.",
  },
  {
    to: publicPaths.meta,
    icon: "i-heroicons-chart-bar",
    title: "Méta de la communauté",
    text: "Parties analysées, durée moyenne, héros les plus joués et meilleurs winrates du moment.",
  },
];

const faqs = [
  {
    q: "Le daemon envoie-t-il mes replays ?",
    a: "Non. Il lit le fichier .StormReplay sur ton PC et n'envoie que les statistiques et événements extraits : joueurs, héros, talents, morts, niveaux, structures, positions. Le replay lui-même reste sur ta machine.",
  },
  {
    q: "Est-ce que ça touche au jeu ?",
    a: "Non. Le daemon ne se branche pas sur Heroes of the Storm : il surveille seulement le dossier où le jeu enregistre ses replays, une fois la partie terminée.",
  },
  {
    q: "Je ne suis pas sur Windows, ou je préfère faire à la main.",
    a: "Le daemon est une application Windows. Sinon, la page Upload accepte tes replays par glisser-déposer.",
  },
  {
    q: "Mes anciennes parties sont-elles prises en compte ?",
    a: "Oui, tant que les fichiers de replay sont encore sur ton disque : au premier lancement, le daemon envoie ceux qu'il trouve dans ton dossier.",
  },
  {
    q: "Que se passe-t-il après une mise à jour du jeu ?",
    a: "Quand une nouvelle version du jeu change le format des replays, HotS Analytics préfère mettre les parties de côté plutôt que d'afficher des chiffres faux. Elles sont importées dès que la version est vérifiée.",
  },
  {
    q: "Qui voit mes statistiques ?",
    a: "Toi. Tu peux ensuite les partager à tes amis, ou publier un profil public si tu le souhaites.",
  },
  {
    q: "Puis-je voir des statistiques sans créer de compte ?",
    a: "Oui : les pages Méta (tier list, fiches héros avec tous les talents, meilleurs héros par carte) sont publiques. Elles ne montrent que des moyennes calculées sur toutes les parties, jamais les données d'un joueur.",
  },
  {
    q: "Comment je me connecte ?",
    a: "Avec ton compte Google, ou Battle.net quand l'instance le propose. Il n'y a pas de mot de passe de plus à retenir.",
  },
];

useSiteSeo({
  title,
  description,
  path: publicPaths.home,
  image: "/og/index.png",
});
useHead({ titleTemplate: "%s | HotS Analytics" });

useHead({
  script: [
    {
      type: "application/ld+json",
      innerHTML: JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "WebApplication",
            name: "HotS Analytics",
            description,
            applicationCategory: "GameApplication",
            operatingSystem: "Web, Windows (daemon de synchronisation)",
            inLanguage: "fr",
          },
          {
            "@type": "FAQPage",
            mainEntity: faqs.map((f) => ({
              "@type": "Question",
              name: f.q,
              acceptedAnswer: { "@type": "Answer", text: f.a },
            })),
          },
        ],
      }),
    },
  ],
});

// Already signed in? Skip the landing. Client-only on purpose (see the header comment).
onMounted(async () => {
  const me = await $fetch<{ user: { id: string } | null }>("/auth/me", {
    baseURL: config.public.apiBase,
    credentials: "include",
  }).catch(() => null);
  if (me?.user) await navigateTo("/dashboard", { replace: true });
});

const steps = [
  {
    title: "Installe le daemon",
    body: "Une petite application Windows, dans la barre des tâches. Elle surveille ton dossier de replays et peut se mettre à jour toute seule.",
  },
  {
    title: "Joue comme d'habitude",
    body: "À la fin de chaque partie, le daemon lit le replay sur ton PC et envoie uniquement les statistiques extraites. Le fichier ne bouge pas.",
  },
  {
    title: "Ouvre ton dashboard",
    body: "Winrate, chronologie, heatmaps, axes de travail : tout est déjà à jour. Tu peux aussi glisser-déposer des replays à la main.",
  },
];

const showcases = [
  {
    id: "dashboard",
    image: "dashboard",
    alt: "Le dashboard : winrate, parties jouées, winrate glissant, chantier numéro un et dernières parties.",
    title: "Un tableau de bord qui te parle de toi",
    body: "Winrate, forme sur tes 20 dernières parties, dernière session, et ton chantier numéro un : la mesure sur laquelle tes victoires et tes défaites s'écartent le plus.",
  },
  {
    id: "timeline",
    image: "match-timeline",
    alt: "La chronologie d'une partie : niveaux des deux équipes, morts et structures détruites sur une même ligne de temps.",
    title: "La chronologie de chaque partie",
    body: "Niveaux d'équipe, morts, structures et objectifs sur une seule ligne de temps. Rejoue la partie à ton rythme et retrouve le combat qui a tout changé.",
  },
  {
    id: "heatmaps",
    image: "match-heatmaps",
    alt: "Une heatmap des kills et des morts superposée à la carte Cursed Hollow.",
    title: "Des heatmaps sur la vraie carte",
    body: "Où tu meurs, où tu fais tes kills, où tu te places. Héros par héros ou pour toute l'équipe, directement sur la carte de la partie.",
  },
  {
    id: "analysis",
    image: "analysis",
    alt: "La page Diagnostic : patterns récurrents et métriques qui séparent victoires et défaites.",
    title: "Ce qui sépare tes victoires de tes défaites",
    body: "Morts par 10 minutes, temps passé mort, XP par minute : l'écart entre tes victoires et tes défaites, avec sa marge de bruit pour ne pas conclure sur trois parties.",
  },
];

const more = [
  { name: "Live Draft", text: "Suis la draft en cours : les deux équipes et les stats classées de chaque joueur." },
  { name: "Héros", text: "Winrate, KDA moyen et participation aux kills pour chaque héros que tu joues." },
  { name: "Cartes", text: "Ton winrate sur chaque carte, et la méta de la carte avant de la jouer." },
  { name: "Talents", text: "Le meilleur build d'un héros, d'une carte ou des deux, palier par palier." },
  { name: "Joueurs croisés", text: "Tous ceux que tu as rencontrés, alliés ou adversaires, avec votre historique." },
  { name: "Face-à-face", text: "Compare-toi à un joueur : playstyle, héros signatures, synergie en duo, contres." },
  { name: "Récap de session", text: "Le bilan d'une soirée : record, écart à ta moyenne, détail des parties." },
  { name: "Objectifs", text: "Fixe-toi des cibles mesurables et vois-les avancer partie après partie." },
  { name: "Amis", text: "Consulte les statistiques de tes amis, après acceptation de leur part." },
  { name: "Profil public", text: "Une page à partager avec ton winrate et tes héros, si tu veux la montrer." },
];
</script>

<template>
  <div>
    <!-- Hero: the headline, then the chart it talks about -->
    <section class="lp-hero mx-auto max-w-7xl px-5 pb-16 pt-14 sm:px-8 sm:pt-20">
      <div class="grid gap-10 lg:grid-cols-12 lg:items-end">
        <h1
          class="lp-headline font-heading text-balance font-extrabold lg:col-span-8"
        >
          Retrouve le moment où ta partie a basculé.
        </h1>
        <div class="lg:col-span-4 lg:pb-3">
          <p class="max-w-md text-lg leading-relaxed text-muted">
            HotS Analytics lit tes replays Heroes of the Storm et les transforme en statistiques, en chronologie
            et en pistes de progression.
          </p>
          <div class="mt-7 flex flex-wrap items-center gap-3">
            <UButton to="/login" color="primary" size="xl">Créer mon compte</UButton>
            <UButton href="#fonctionnalites" color="neutral" variant="outline" size="xl">Voir ce que ça donne</UButton>
          </div>
        </div>
      </div>

      <div class="mt-14 rounded-[var(--radius-lg)] border border-border bg-surface/60 p-4 sm:p-7">
        <LandingMatchTimelineHero />
      </div>
    </section>

    <!-- Installation: a genuine sequence -->
    <section id="installation" class="lp-section border-t border-border">
      <div class="mx-auto max-w-7xl px-5 sm:px-8">
        <h2 class="lp-h2 font-heading font-bold">Installe-le une fois, le reste est automatique.</h2>
        <ol class="mt-12 grid gap-10 md:grid-cols-3 md:gap-0">
          <li
            v-for="(step, i) in steps"
            :key="step.title"
            class="md:border-l md:border-border md:px-8 md:first:border-l-0 md:first:pl-0"
          >
            <span class="font-heading text-5xl font-extrabold text-brand/70" aria-hidden="true">{{ i + 1 }}</span>
            <h3 class="mt-3 font-heading text-xl font-semibold">{{ step.title }}</h3>
            <p class="mt-3 max-w-sm leading-relaxed text-muted">{{ step.body }}</p>
          </li>
        </ol>
        <div class="mt-12 flex flex-wrap items-center gap-x-6 gap-y-3">
          <UButton
            href="https://github.com/aifedespaix/hots-stats/releases/latest"
            color="primary"
            variant="soft"
            size="lg"
            icon="i-heroicons-arrow-down-tray"
          >
            Télécharger le daemon Windows
          </UButton>
          <span class="text-sm text-muted">Pas sur Windows ? Envoie tes replays par glisser-déposer.</span>
        </div>
      </div>
    </section>

    <!-- Features -->
    <section id="fonctionnalites" class="lp-section border-t border-border">
      <div class="mx-auto max-w-7xl px-5 sm:px-8">
        <h2 class="lp-h2 max-w-3xl font-heading font-bold">Ce que tu vois dans tes parties, et ce que tu en fais.</h2>

        <div class="mt-16 flex flex-col gap-24">
          <article
            v-for="(item, i) in showcases"
            :id="item.id"
            :key="item.id"
            class="grid items-center gap-8 lg:grid-cols-12 lg:gap-14"
          >
            <div class="lg:col-span-7" :class="i % 2 === 1 ? 'lg:order-2' : ''">
              <img
                :src="`/screens/${item.image}.webp`"
                :alt="item.alt"
                width="1600"
                height="1000"
                loading="lazy"
                decoding="async"
                class="lp-shot w-full rounded-[var(--radius-lg)] border border-border"
              >
            </div>
            <div class="lg:col-span-5" :class="i % 2 === 1 ? 'lg:order-1' : ''">
              <h3 class="font-heading text-2xl font-bold leading-tight sm:text-3xl">{{ item.title }}</h3>
              <p class="mt-4 max-w-md text-lg leading-relaxed text-muted">{{ item.body }}</p>
            </div>
          </article>
        </div>

        <h3 class="mt-28 font-heading text-2xl font-bold sm:text-3xl">Et aussi</h3>
        <dl class="mt-8 grid border-t border-border md:grid-cols-2 md:gap-x-16">
          <div v-for="entry in more" :key="entry.name" class="border-b border-border py-5">
            <dt class="font-heading text-lg font-semibold">{{ entry.name }}</dt>
            <dd class="mt-1 max-w-lg text-muted">{{ entry.text }}</dd>
          </div>
        </dl>
      </div>
    </section>

    <!-- Public community stats: static links only (this page is prerendered, no API data at
    build time), which is also the main internal link from the home page into /meta. -->
    <section id="meta" class="lp-section border-t border-border">
      <div class="mx-auto max-w-7xl px-5 sm:px-8">
        <h2 class="lp-h2 max-w-3xl font-heading font-bold">Jette un œil à la méta, sans compte.</h2>
        <p class="mt-4 max-w-2xl text-muted">
          Les statistiques de toutes les parties envoyées par la communauté, en accès libre : uniquement des moyennes,
          aucune donnée personnelle.
        </p>
        <ul class="mt-10 grid gap-4 md:grid-cols-3">
          <li v-for="card in metaCards" :key="card.to">
            <NuxtLink
              :to="card.to"
              class="block h-full rounded-xl border border-border bg-surface p-6 transition-colors hover:border-brand"
            >
              <UIcon :name="card.icon" class="h-6 w-6 text-brand" />
              <p class="mt-4 font-heading text-lg font-semibold">{{ card.title }}</p>
              <p class="mt-2 text-sm leading-relaxed text-muted">{{ card.text }}</p>
            </NuxtLink>
          </li>
        </ul>
      </div>
    </section>

    <!-- FAQ -->
    <section id="faq" class="lp-section border-t border-border">
      <div class="mx-auto grid max-w-7xl gap-10 px-5 sm:px-8 lg:grid-cols-12">
        <h2 class="lp-h2 font-heading font-bold lg:col-span-4">Questions fréquentes</h2>
        <div class="lg:col-span-8">
          <details v-for="item in faqs" :key="item.q" class="lp-faq group border-b border-border first:border-t">
            <summary class="flex cursor-pointer items-center justify-between gap-6 py-5 font-heading text-lg font-semibold">
              {{ item.q }}
              <UIcon
                name="i-heroicons-plus"
                class="h-5 w-5 shrink-0 text-muted transition-transform group-open:rotate-45"
              />
            </summary>
            <p class="max-w-2xl pb-6 leading-relaxed text-muted">{{ item.a }}</p>
          </details>
        </div>
      </div>
    </section>

    <!-- Closing call to action -->
    <section class="lp-section border-t border-border">
      <div class="mx-auto max-w-7xl px-5 sm:px-8">
        <h2 class="lp-headline-sm max-w-4xl font-heading text-balance font-extrabold">
          Ton historique est déjà sur ton disque.
        </h2>
        <p class="mt-6 max-w-xl text-lg leading-relaxed text-muted">
          Heroes of the Storm garde tes replays. Branche le daemon, et tes anciennes parties rejoignent tes
          statistiques.
        </p>
        <div class="mt-9 flex flex-wrap items-center gap-3">
          <UButton to="/login" color="primary" size="xl">Créer mon compte</UButton>
          <UButton to="/login" color="neutral" variant="outline" size="xl">Se connecter</UButton>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.lp-headline {
  font-size: clamp(2.6rem, 7.4vw, 6.4rem);
  line-height: 0.94;
  letter-spacing: -0.035em;
}
.lp-headline-sm {
  font-size: clamp(2.2rem, 5.6vw, 4.6rem);
  line-height: 0.98;
  letter-spacing: -0.03em;
}
.lp-h2 {
  font-size: clamp(1.8rem, 3.6vw, 2.8rem);
  line-height: 1.05;
  letter-spacing: -0.02em;
}
.lp-section {
  padding-block: clamp(4.5rem, 9vw, 8rem);
}
.lp-shot {
  box-shadow: 0 40px 90px -40px color-mix(in oklab, var(--color-brand) 55%, transparent);
}
.lp-faq summary {
  list-style: none;
}
.lp-faq summary::-webkit-details-marker {
  display: none;
}
</style>
