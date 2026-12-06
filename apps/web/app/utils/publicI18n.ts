import { type PublicLocale, type PublicRolePage, PUBLIC_ROLE_PAGES } from "./publicRoles";

/**
 * Locales of the public (indexable) pages: French at /meta/..., English at
 * /en/meta/... -- the same page files, duplicated under /en by the
 * `pages:extend` hook in nuxt.config.ts (`englishRoutePath`). Everything that
 * differs between the two lives here: URL segments, paths, and the copy.
 *
 * Relative imports only (no "~"): nuxt.config.ts imports this file.
 */
export type { PublicLocale } from "./publicRoles";
export const PUBLIC_LOCALES: PublicLocale[] = ["fr", "en"];

/** French URL segment -> English one (static segments of /meta routes). */
const SEGMENT_EN: Record<string, string> = { heros: "heroes", contre: "vs", cartes: "maps", patchs: "patches" };
const SEGMENT_FR: Record<string, string> = Object.fromEntries(Object.entries(SEGMENT_EN).map(([fr, en]) => [en, fr]));

export function localeOfPath(path: string): PublicLocale {
  return path === "/en" || path.startsWith("/en/") ? "en" : "fr";
}

/** Nuxt route path of a French /meta page -> its English twin ("/meta/heros/:slug()" -> "/en/meta/heroes/:slug()"). */
export function englishRoutePath(frenchRoutePath: string): string {
  return `/en${frenchRoutePath
    .split("/")
    .map((segment) => SEGMENT_EN[segment] ?? segment)
    .join("/")}`;
}

/** Whether a path is one of the public /meta pages (the ones that exist in both languages). */
export function isPublicMetaPath(path: string): boolean {
  const bare = path.replace(/^\/en(?=\/|$)/, "");
  return bare === "/meta" || bare.startsWith("/meta/");
}

/**
 * The same public page in the other language (role slugs included), or null
 * for a page that only exists in French (landing, profiles, login).
 */
export function translatePublicPath(path: string, to: PublicLocale): string | null {
  if (!isPublicMetaPath(path)) return null;
  const from = localeOfPath(path);
  const segments = path.replace(/^\/en(?=\/|$)/, "").split("/");
  const table = to === "en" ? SEGMENT_EN : SEGMENT_FR;
  const out = segments.map((segment, index) => {
    if (segments[index - 1] === "roles") {
      const page = PUBLIC_ROLE_PAGES.find((p) => p.slug[from] === segment);
      return page ? page.slug[to] : segment;
    }
    return from === to ? segment : (table[segment] ?? segment);
  });
  const joined = out.join("/");
  return to === "en" ? `/en${joined}` : joined;
}

export function publicPathsFor(locale: PublicLocale) {
  const base = locale === "en" ? "/en/meta" : "/meta";
  const seg = (fr: string) => (locale === "en" ? (SEGMENT_EN[fr] ?? fr) : fr);
  return {
    /** Root of the breadcrumbs: the landing in French; English has no landing, its root is /en/meta. */
    home: locale === "en" ? null : "/",
    meta: base,
    heroes: `${base}/${seg("heros")}`,
    hero: (heroId: string) => `${base}/${seg("heros")}/${heroId}`,
    versus: (heroId: string, opponentId: string) => `${base}/${seg("heros")}/${heroId}/${seg("contre")}/${opponentId}`,
    role: (page: PublicRolePage) => `${base}/roles/${page.slug[locale]}`,
    maps: `${base}/${seg("cartes")}`,
    map: (mapId: string) => `${base}/${seg("cartes")}/${mapId}`,
    patches: `${base}/${seg("patchs")}`,
    patch: (patch: string) => `${base}/${seg("patchs")}/${patch}`,
  };
}
export type PublicPaths = ReturnType<typeof publicPathsFor>;

const GAME_MODES: Record<PublicLocale, Record<string, string>> = {
  fr: {
    QuickMatch: "Partie rapide",
    UnrankedDraft: "Draft non classée",
    HeroLeague: "Ligue des héros",
    TeamLeague: "Ligue par équipe",
    StormLeague: "Ligue des tempêtes",
    ARAM: "ARAM",
    Custom: "Personnalisée",
    Brawl: "Baston",
  },
  en: {
    QuickMatch: "Quick Match",
    UnrankedDraft: "Unranked Draft",
    HeroLeague: "Hero League",
    TeamLeague: "Team League",
    StormLeague: "Storm League",
    ARAM: "ARAM",
    Custom: "Custom",
    Brawl: "Brawl",
  },
};

export function gameModeLabel(mode: string, locale: PublicLocale): string {
  return GAME_MODES[locale][mode] ?? mode;
}

export function roleLabel(role: string | null | undefined, locale: PublicLocale): string {
  const page = PUBLIC_ROLE_PAGES.find((p) => p.role === role);
  if (page) return page.label[locale];
  return locale === "en" ? "Unknown role" : "Rôle inconnu";
}

const s = (n: number) => (n > 1 ? "s" : "");

/** Copy of the public pages. French is the reference; English mirrors its shape (checked by the type). */
const fr = {
  lang: { name: "Français", switchTo: "English", switchLabel: "Read this page in English" },
  layout: {
    nav: { meta: "Méta", heroes: "Héros", maps: "Cartes", patches: "Patchs" },
    mainNav: "Navigation principale",
    dashboard: "Mon dashboard",
    signIn: "Se connecter",
    tagline: "Statistiques Heroes of the Storm calculées automatiquement à partir des replays de la communauté.",
    statsTitle: "Statistiques",
    footerMeta: "Méta de la communauté",
    footerHeroes: "Tier list et stats des héros",
    footerMaps: "Meilleurs héros par carte",
    footerPatches: "Talents modifiés par patch",
    bestRole: (plural: string) => `Meilleurs ${plural}`,
    accountTitle: "Ton compte",
    signUp: "Connexion / inscription",
    disclaimer:
      "Site de fans non affilié à Blizzard Entertainment. Heroes of the Storm est une marque de Blizzard Entertainment, Inc.",
  },
  modes: { all: "Tous modes", ranked: "Classé", quickmatch: "Partie rapide", aram: "ARAM", aria: "Mode de jeu" },
  cta: {
    title: "Et toi, tu joues comment ?",
    text: "Connecte-toi et installe le daemon : tes replays sont analysés automatiquement -- winrate par héros et par carte, talents, progression, adversaires croisés, live draft.",
    openDashboard: "Ouvrir mon dashboard",
    create: "Créer mon compte gratuitement",
  },
  crumbs: { home: "Accueil", meta: "Méta", heroes: "Héros", maps: "Cartes", patches: "Patchs", aria: "Fil d'Ariane" },
  errors: {
    unavailable: "Statistiques indisponibles",
    hero: "Héros introuvable",
    map: "Carte introuvable",
    role: "Rôle introuvable",
    matchup: "Matchup introuvable",
    patch: "Patch introuvable",
  },
  table: {
    hero: "Héros",
    games: "Parties",
    popularity: "Popularité",
    winrate: "Winrate",
    kda: "KDA",
    kp: "Part. kills",
    smallSample: "Échantillon faible",
  },
  stat: {
    winrate: "Winrate",
    games: "Parties",
    popularity: "Popularité",
    ofGames: "des parties",
    kda: "KDA",
    kp: "Participation aux kills",
    smallSample: "Échantillon faible",
    gamesCount: (n: number) => `${n} partie${s(n)}`,
    vsUsual: (delta: string) => `${delta} vs habituel`,
  },
  overview: {
    title: "Méta HotS : statistiques de la communauté",
    description: (patch: string | null, games: number) =>
      `Méta Heroes of the Storm${patch ? ` (patch ${patch})` : ""} : héros les plus joués, meilleurs winrates, durée des parties, calculés sur ${games} parties réelles de la communauté.`,
    h1: "Méta Heroes of the Storm",
    intro: "Statistiques calculées automatiquement sur toutes les parties envoyées par les joueurs de HotS Analytics",
    lastPatch: "dernier patch vu :",
    noPersonal: "Aucune donnée personnelle : uniquement des agrégats.",
    keyFigures: "Chiffres clés",
    matches: "Parties analysées",
    players: "Joueurs rencontrés",
    heroesPlayed: "Héros joués",
    avgDuration: "Durée moyenne",
    lastGame: "Dernière partie :",
    mostPlayed: "Héros les plus joués",
    ofGames: (pct: string) => `${pct} des parties`,
    noGames: "Pas encore de partie dans ce mode.",
    best: "Meilleurs winrates",
    notEnough: (min: number) => `Pas encore assez de parties : un héros doit en compter au moins ${min} pour être classé.`,
    byMode: "Répartition par mode de jeu",
    explore: "Explorer",
    tierList: "Tier list des héros",
    tierListText: (n: number) => `Winrate, popularité, KDA et participation aux kills des ${n} héros joués.`,
    byMap: "Héros par carte",
    byMapText: "Les héros qui gagnent le plus sur chaque champ de bataille en partie classée.",
    patches: "Talents modifiés par patch",
    patchesText: "Ce qui a changé à chaque mise à jour, héros par héros, avec les descriptions.",
  },
  heroes: {
    title: "Tier list HotS : winrate et popularité de tous les héros",
    description: (games: number) =>
      `Tier list Heroes of the Storm basée sur ${games} parties réelles : winrate, taux de sélection, KDA et participation aux kills de chaque héros, par mode de jeu.`,
    h1: "Tier list des héros de Heroes of the Storm",
    intro: (games: string, min: number) =>
      `Winrate, popularité (part des parties où le héros est joué), KDA et participation aux kills, sur ${games} parties de la communauté. Un astérisque signale un échantillon de moins de ${min} parties.`,
    rolesNav: "Meilleurs héros par rôle",
    search: "Rechercher un héros",
    allRoles: "Tous les rôles",
    filterRole: "Filtrer par rôle",
    ctaTitle: "Compare-toi à la communauté",
    ctaText:
      "Une fois connecté, chaque héros affiche ton propre winrate face à celui de la communauté, tes meilleurs talents et tes pires matchups.",
  },
  hero: {
    title: (name: string) => `${name} : stats, talents et build (HotS)`,
    description: (name: string, stats: string | null, patch: string) =>
      `${name} sur Heroes of the Storm : ${stats ? `${stats}, ` : ""}talents du patch ${patch} expliqués en français, build populaire, meilleurs et pires matchups.`,
    statsShort: (winrate: string, games: number) => `${winrate} de winrate sur ${games} parties`,
    h1: (name: string) => `${name} : statistiques et talents`,
    summary: (name: string, role: string, winrate: string, games: number, pick: string) =>
      `${name} (${role}) affiche ${winrate} de victoires sur ${games} parties de la communauté, et est joué dans ${pick} des parties.`,
    summaryEmpty: (name: string, patch: string) =>
      `Aucune partie de ${name} n'a encore été analysée dans ce mode : retrouve ci-dessous tous ses talents du patch ${patch}.`,
    statsOf: (name: string) => `Statistiques de ${name}`,
    popularBuild: "Build le plus joué",
    pasteCode: "Colle ce code dans le chat du jeu",
    level: (tier: number) => `Niv. ${tier}`,
    talentsOf: (name: string, patch: string) => `Talents de ${name} (patch ${patch})`,
    tierAria: (tier: number) => `Talents de niveau ${tier}`,
    tierTitle: (tier: number) => `Niveau ${tier}`,
    noData: "Aucune donnée.",
    changedIn: (patch: string) => `modifié au patch ${patch}`,
    matchupsOf: (name: string) => `Matchups de ${name}`,
    bestMatchups: "Meilleurs matchups",
    worstMatchups: "Pires matchups",
    noBest: "Pas encore assez de parties pour dégager un matchup fiable.",
    noWorst: "Pas encore assez de parties pour dégager une faiblesse fiable.",
    againstEach: (name: string) => `${name} contre chaque héros`,
    againstEachText: (name: string, baseline: string, min: number) =>
      `Winrate de ${name} quand ce héros est dans l'équipe adverse, comparé à son winrate habituel (${baseline}). Adversaires rencontrés au moins ${min} fois.`,
    against: (name: string) => `contre ${name}`,
    gamesShort: (n: number) => `${n} p.`,
    byMap: (name: string) => `${name} par carte`,
    others: (role: string) => `Autres héros : ${role}`,
    ctaTitle: (name: string) => `Ton winrate sur ${name}`,
    ctaText: (name: string) =>
      `Connecte-toi pour comparer tes parties de ${name} à la communauté : tes talents gagnants, tes pires matchups et ta progression.`,
  },
  versus: {
    title: (a: string, b: string) => `${a} contre ${b} (HotS)`,
    description: (a: string, b: string, winrate: string, games: number, delta: string) =>
      `${a} contre ${b} sur Heroes of the Storm : ${winrate} de victoires sur ${games} parties (${delta} par rapport à son winrate habituel), KDA et participation aux kills.`,
    descriptionEmpty: (a: string, b: string) =>
      `${a} contre ${b} sur Heroes of the Storm : statistiques du matchup d'après les parties de la communauté.`,
    crumb: (b: string) => `contre ${b}`,
    vs: "contre",
    h1: (a: string, b: string) => `${a} contre ${b}`,
    never: (a: string, b: string) => `${a} n'a pas encore affronté ${b} dans les parties analysées.`,
    verdict: (a: string, b: string, winrate: string, games: number, delta: number) => {
      const side =
        Math.abs(delta) < 2
          ? "ce matchup ne change presque rien à ses chances"
          : delta > 0
            ? `${a} gagne ${delta} points de winrate de plus que d'habitude`
            : `${a} perd ${-delta} points de winrate par rapport à d'habitude`;
      return `Face à ${b}, ${a} gagne ${winrate} de ses parties (${games} parties) : ${side}.`;
    },
    lowSample: (min: number) => `Échantillon faible (moins de ${min} parties) : à prendre avec prudence.`,
    pick: "Changer d'adversaire",
    searchHero: "Chercher un héros",
    numbers: "Statistiques du matchup",
    both: "Les deux héros",
    sideStats: (winrate: string, games: number) => `${winrate} de victoires sur ${games} parties`,
    noGames: "pas encore de partie",
    talentsAndStats: "Talents et stats",
    reverse: (b: string) => `Voir le matchup du point de vue de ${b}`,
    ctaTitle: (b: string) => `Et toi, contre ${b} ?`,
    ctaText: (b: string) =>
      `Connecte-toi pour voir tes propres résultats face à ${b}, et les adversaires qui te posent le plus de problèmes.`,
  },
  role: {
    title: (plural: string, label: string) => `Meilleurs ${plural} HotS : tier list ${label.toLowerCase()}`,
    description: (plural: string, names: string[], count: number) =>
      names.length > 0
        ? `Les meilleurs ${plural} de Heroes of the Storm en ce moment : ${names.join(", ")}. Winrate, popularité et KDA des ${count} ${plural}, d'après les parties de la communauté.`
        : `Tier list des ${plural} de Heroes of the Storm : winrate, popularité et KDA de chacun des ${count} ${plural}, d'après les parties de la communauté.`,
    h1: (plural: string) => `Meilleurs ${plural} de Heroes of the Storm`,
    otherRoles: "Autres rôles",
    podium: "Le podium du moment",
    onGames: (games: number) => `sur ${games} parties`,
    notEnough: (min: number) => `Pas encore assez de parties : un héros doit en compter au moins ${min} pour être classé.`,
    popular: (games: number, label: string) =>
      `${games} parties jouées avec un ${label.toLowerCase()} ; le plus populaire est`,
    popularShare: (pct: string) => `(${pct} des parties).`,
    all: (plural: string) => `Tous les ${plural}`,
    ctaTitle: (label: string) => `Quel ${label.toLowerCase()} te réussit le mieux ?`,
    ctaText: "Connecte-toi pour voir ton winrate sur chacun de ces héros, comparé à la communauté, et tes talents gagnants.",
  },
  maps: {
    title: "Cartes HotS : meilleurs héros par champ de bataille",
    description:
      "Tous les champs de bataille de Heroes of the Storm : nombre de parties, durée moyenne et héros les plus performants sur chaque carte en partie classée.",
    h1: "Champs de bataille de Heroes of the Storm",
    intro: "Choisis une carte pour voir les héros qui y gagnent le plus en partie classée, d'après les parties de la communauté.",
    line: (games: number, duration: string) => `${games} parties · ${duration} en moyenne`,
    none: "Pas encore de partie dans ce mode",
    ctaTitle: "Tes meilleures cartes",
    ctaText:
      "Connecte-toi pour voir ton winrate sur chaque carte, tes héros les plus efficaces et l'impact de ton équipe sur les objectifs.",
  },
  map: {
    title: (name: string) => `${name} : meilleurs héros (HotS)`,
    description: (name: string, top: string[], ranked: number) =>
      top.length > 0
        ? `Meilleurs héros sur ${name} (Heroes of the Storm) en partie classée : ${top.join(", ")}... Winrate, popularité et KDA sur ${ranked} parties.`
        : `${name} sur Heroes of the Storm : statistiques de la communauté, durée moyenne des parties et meilleurs héros en partie classée.`,
    h1: (name: string) => `${name} : meilleurs héros`,
    intro: (games: number, name: string, ranked: number, duration: string) =>
      `${games} parties analysées sur ${name}, dont ${ranked} en partie classée, pour une durée moyenne de ${duration}.`,
    none: (name: string) => `Aucune partie sur ${name} n'a encore été analysée.`,
    metaTitle: "Héros les plus performants en partie classée",
    metaText: (min: number) =>
      `Classés par winrate « prudent » (borne basse de Wilson) : un héros à 3 victoires sur 3 ne passe pas devant un héros à 58 % sur 40 parties. Minimum ${min} parties par héros.`,
    notEnough: "Pas encore assez de parties classées sur cette carte pour établir un classement fiable.",
    ctaTitle: (name: string) => `Ton winrate sur ${name}`,
    ctaText:
      "Connecte-toi pour voir tes propres résultats sur cette carte : tes meilleurs héros, l'impact de ton équipe sur les objectifs et tes axes de progression.",
  },
  patches: {
    title: "Patchs HotS : talents modifiés à chaque mise à jour",
    description: (since: string, latest: string | null, count: number) =>
      `Les talents de Heroes of the Storm modifiés à chaque patch depuis le ${since}${latest ? `, jusqu'au patch ${latest} (${count} talents)` : ""}, héros par héros, avec leur description en français.`,
    h1: "Talents modifiés à chaque patch",
    intro: (since: string) =>
      `Pour chaque mise à jour de Heroes of the Storm depuis le patch ${since}, les talents dont c'est la dernière modification (texte, valeurs, temps de recharge ou position dans le palier). Un talent retouché plusieurs fois n'apparaît qu'au patch de sa dernière modification.`,
    patch: (patch: string) => `Patch ${patch}`,
    talents: (n: number) => `${n} talent${s(n)}`,
    andOthers: (n: number) => ` et ${n} autres`,
    ctaTitle: "Tes talents sont-ils encore à jour ?",
    ctaText:
      "Une fois connecté, chaque partie signale les talents modifiés depuis qu'elle a été jouée, et l'analyseur de talents te dit lesquels te font gagner.",
  },
  patchPage: {
    title: (patch: string) => `Patch ${patch} HotS : talents modifiés`,
    description: (patch: string, count: number, names: string[]) =>
      `Patch ${patch} de Heroes of the Storm : ${count} talents modifiés (${names.slice(0, 5).join(", ")}${names.length > 5 ? "..." : ""}), avec leur description actuelle en français.`,
    h1: (patch: string) => `Patch ${patch} : talents modifiés`,
    intro: (count: number, heroes: number) =>
      `${count} talent${s(count)} de ${heroes} héros modifiés pour la dernière fois dans ce patch. Les descriptions sont celles du jeu aujourd'hui.`,
  },
};

type Copy = typeof fr;

const en: Copy = {
  lang: { name: "English", switchTo: "Français", switchLabel: "Lire cette page en français" },
  layout: {
    nav: { meta: "Meta", heroes: "Heroes", maps: "Maps", patches: "Patches" },
    mainNav: "Main navigation",
    dashboard: "My dashboard",
    signIn: "Sign in",
    tagline: "Heroes of the Storm statistics computed automatically from the community's replays.",
    statsTitle: "Statistics",
    footerMeta: "Community meta",
    footerHeroes: "Hero tier list and stats",
    footerMaps: "Best heroes per map",
    footerPatches: "Talent changes per patch",
    bestRole: (plural: string) => `Best ${plural}`,
    accountTitle: "Your account",
    signUp: "Sign in / sign up",
    disclaimer:
      "Fan site, not affiliated with Blizzard Entertainment. Heroes of the Storm is a trademark of Blizzard Entertainment, Inc.",
  },
  modes: { all: "All modes", ranked: "Ranked", quickmatch: "Quick Match", aram: "ARAM", aria: "Game mode" },
  cta: {
    title: "How do you play?",
    text: "Sign in and install the daemon: your replays are analysed automatically -- winrate per hero and per map, talents, progress, players you met, live draft. (The dashboard is in French.)",
    openDashboard: "Open my dashboard",
    create: "Create my free account",
  },
  crumbs: { home: "Home", meta: "Meta", heroes: "Heroes", maps: "Maps", patches: "Patches", aria: "Breadcrumb" },
  errors: {
    unavailable: "Statistics unavailable",
    hero: "Hero not found",
    map: "Map not found",
    role: "Role not found",
    matchup: "Matchup not found",
    patch: "Patch not found",
  },
  table: {
    hero: "Hero",
    games: "Games",
    popularity: "Popularity",
    winrate: "Winrate",
    kda: "KDA",
    kp: "Kill part.",
    smallSample: "Small sample",
  },
  stat: {
    winrate: "Winrate",
    games: "Games",
    popularity: "Popularity",
    ofGames: "of games",
    kda: "KDA",
    kp: "Kill participation",
    smallSample: "Small sample",
    gamesCount: (n: number) => `${n} game${s(n)}`,
    vsUsual: (delta: string) => `${delta} vs usual`,
  },
  overview: {
    title: "HotS meta: community statistics",
    description: (patch, games) =>
      `Heroes of the Storm meta${patch ? ` (patch ${patch})` : ""}: most played heroes, best winrates, game length, computed from ${games} real community games.`,
    h1: "Heroes of the Storm meta",
    intro: "Statistics computed automatically from every game uploaded by HotS Analytics players",
    lastPatch: "latest patch seen:",
    noPersonal: "No personal data: aggregates only.",
    keyFigures: "Key figures",
    matches: "Games analysed",
    players: "Players met",
    heroesPlayed: "Heroes played",
    avgDuration: "Average length",
    lastGame: "Latest game:",
    mostPlayed: "Most played heroes",
    ofGames: (pct) => `${pct} of games`,
    noGames: "No game in this mode yet.",
    best: "Best winrates",
    notEnough: (min) => `Not enough games yet: a hero needs at least ${min} to be ranked.`,
    byMode: "Games per mode",
    explore: "Explore",
    tierList: "Hero tier list",
    tierListText: (n) => `Winrate, popularity, KDA and kill participation of the ${n} heroes played.`,
    byMap: "Heroes per map",
    byMapText: "The heroes that win the most on each battleground in ranked games.",
    patches: "Talent changes per patch",
    patchesText: "What changed in every update, hero by hero, with the talent descriptions.",
  },
  heroes: {
    title: "HotS tier list: winrate and popularity of every hero",
    description: (games) =>
      `Heroes of the Storm tier list based on ${games} real games: winrate, pick rate, KDA and kill participation of every hero, per game mode.`,
    h1: "Heroes of the Storm hero tier list",
    intro: (games, min) =>
      `Winrate, popularity (share of games the hero is played in), KDA and kill participation, over ${games} community games. An asterisk marks a sample under ${min} games.`,
    rolesNav: "Best heroes per role",
    search: "Search a hero",
    allRoles: "All roles",
    filterRole: "Filter by role",
    ctaTitle: "Compare yourself to the community",
    ctaText:
      "Once signed in, every hero shows your own winrate next to the community's, your best talents and your worst matchups.",
  },
  hero: {
    title: (name) => `${name}: stats, talents and build (HotS)`,
    description: (name, stats, patch) =>
      `${name} in Heroes of the Storm: ${stats ? `${stats}, ` : ""}every talent of patch ${patch} explained, most played build, best and worst matchups.`,
    statsShort: (winrate, games) => `${winrate} winrate over ${games} games`,
    h1: (name) => `${name}: stats and talents`,
    summary: (name, role, winrate, games, pick) =>
      `${name} (${role}) wins ${winrate} of ${games} community games, and is played in ${pick} of games.`,
    summaryEmpty: (name, patch) => `No ${name} game analysed in this mode yet: here are all of the hero's patch ${patch} talents.`,
    statsOf: (name) => `${name} statistics`,
    popularBuild: "Most played build",
    pasteCode: "Paste this code in the game chat",
    level: (tier) => `Lvl ${tier}`,
    talentsOf: (name, patch) => `${name} talents (patch ${patch})`,
    tierAria: (tier) => `Level ${tier} talents`,
    tierTitle: (tier) => `Level ${tier}`,
    noData: "No data.",
    changedIn: (patch) => `changed in patch ${patch}`,
    matchupsOf: (name) => `${name} matchups`,
    bestMatchups: "Best matchups",
    worstMatchups: "Worst matchups",
    noBest: "Not enough games yet for a reliable matchup.",
    noWorst: "Not enough games yet for a reliable weakness.",
    againstEach: (name) => `${name} against every hero`,
    againstEachText: (name, baseline, min) =>
      `${name}'s winrate with this hero on the enemy team, compared to its usual winrate (${baseline}). Opponents met at least ${min} times.`,
    against: (name) => `vs ${name}`,
    gamesShort: (n) => `${n} g.`,
    byMap: (name) => `${name} per map`,
    others: (role) => `Other heroes: ${role}`,
    ctaTitle: (name) => `Your winrate on ${name}`,
    ctaText: (name) =>
      `Sign in to compare your ${name} games with the community: your winning talents, worst matchups and progress.`,
  },
  versus: {
    title: (a, b) => `${a} vs ${b} (HotS)`,
    description: (a, b, winrate, games, delta) =>
      `${a} vs ${b} in Heroes of the Storm: ${winrate} winrate over ${games} games (${delta} compared to its usual winrate), KDA and kill participation.`,
    descriptionEmpty: (a, b) => `${a} vs ${b} in Heroes of the Storm: matchup statistics from community games.`,
    crumb: (b) => `vs ${b}`,
    vs: "vs",
    h1: (a, b) => `${a} vs ${b}`,
    never: (a, b) => `${a} hasn't faced ${b} in the analysed games yet.`,
    verdict: (a, b, winrate, games, delta) => {
      const side =
        Math.abs(delta) < 2
          ? "this matchup barely changes its chances"
          : delta > 0
            ? `${a} wins ${delta} points more often than usual`
            : `${a} wins ${-delta} points less often than usual`;
      return `Against ${b}, ${a} wins ${winrate} of its games (${games} games): ${side}.`;
    },
    lowSample: (min) => `Small sample (under ${min} games): take it with a grain of salt.`,
    pick: "Change opponent",
    searchHero: "Search a hero",
    numbers: "Matchup statistics",
    both: "Both heroes",
    sideStats: (winrate, games) => `${winrate} winrate over ${games} games`,
    noGames: "no game yet",
    talentsAndStats: "Talents and stats",
    reverse: (b) => `See the matchup from ${b}'s side`,
    ctaTitle: (b) => `And you, against ${b}?`,
    ctaText: (b) => `Sign in to see your own results against ${b}, and the opponents that give you the most trouble.`,
  },
  role: {
    title: (plural, label) => `Best HotS ${plural}: ${label.toLowerCase()} tier list`,
    description: (plural, names, count) =>
      names.length > 0
        ? `The best Heroes of the Storm ${plural} right now: ${names.join(", ")}. Winrate, popularity and KDA of all ${count} ${plural}, from community games.`
        : `Heroes of the Storm ${plural} tier list: winrate, popularity and KDA of all ${count} ${plural}, from community games.`,
    h1: (plural) => `Best Heroes of the Storm ${plural}`,
    otherRoles: "Other roles",
    podium: "Current podium",
    onGames: (games) => `over ${games} games`,
    notEnough: (min) => `Not enough games yet: a hero needs at least ${min} to be ranked.`,
    popular: (games, label) => `${games} games played with a ${label.toLowerCase()}; the most popular is`,
    popularShare: (pct) => `(${pct} of games).`,
    all: (plural) => `All ${plural}`,
    ctaTitle: (label) => `Which ${label.toLowerCase()} suits you best?`,
    ctaText: "Sign in to see your winrate on each of these heroes, compared to the community, and your winning talents.",
  },
  maps: {
    title: "HotS maps: best heroes per battleground",
    description:
      "Every Heroes of the Storm battleground: number of games, average length and the best performing heroes on each map in ranked games.",
    h1: "Heroes of the Storm battlegrounds",
    intro: "Pick a map to see the heroes that win the most there in ranked games, from community games.",
    line: (games, duration) => `${games} games · ${duration} on average`,
    none: "No game in this mode yet",
    ctaTitle: "Your best maps",
    ctaText: "Sign in to see your winrate on every map, your most effective heroes and your team's impact on objectives.",
  },
  map: {
    title: (name) => `${name}: best heroes (HotS)`,
    description: (name, top, ranked) =>
      top.length > 0
        ? `Best heroes on ${name} (Heroes of the Storm) in ranked games: ${top.join(", ")}... Winrate, popularity and KDA over ${ranked} games.`
        : `${name} in Heroes of the Storm: community statistics, average game length and best heroes in ranked games.`,
    h1: (name) => `${name}: best heroes`,
    intro: (games, name, ranked, duration) =>
      `${games} games analysed on ${name}, ${ranked} of them ranked, lasting ${duration} on average.`,
    none: (name) => `No game on ${name} analysed yet.`,
    metaTitle: "Best performing heroes in ranked games",
    metaText: (min) =>
      `Ranked by "cautious" winrate (Wilson lower bound): a hero at 3 wins out of 3 can't beat one at 58% over 40 games. At least ${min} games per hero.`,
    notEnough: "Not enough ranked games on this map yet for a reliable ranking.",
    ctaTitle: (name) => `Your winrate on ${name}`,
    ctaText: "Sign in to see your own results on this map: your best heroes, your team's impact on objectives and what to work on.",
  },
  patches: {
    title: "HotS patches: talent changes in every update",
    description: (since, latest, count) =>
      `Heroes of the Storm talents changed in every patch since ${since}${latest ? `, up to patch ${latest} (${count} talents)` : ""}, hero by hero, with their descriptions.`,
    h1: "Talent changes per patch",
    intro: (since) =>
      `For every Heroes of the Storm update since patch ${since}, the talents it changed for the last time (text, values, cooldown or position in the tier). A talent reworked several times only shows up in the patch of its latest change.`,
    patch: (patch) => `Patch ${patch}`,
    talents: (n) => `${n} talent${s(n)}`,
    andOthers: (n) => ` and ${n} more`,
    ctaTitle: "Are your talents still up to date?",
    ctaText:
      "Once signed in, every game flags the talents changed since it was played, and the talent analyser tells you which ones make you win.",
  },
  patchPage: {
    title: (patch) => `HotS patch ${patch}: talent changes`,
    description: (patch, count, names) =>
      `Heroes of the Storm patch ${patch}: ${count} talents changed (${names.slice(0, 5).join(", ")}${names.length > 5 ? "..." : ""}), with their current description.`,
    h1: (patch) => `Patch ${patch}: talent changes`,
    intro: (count, heroes) =>
      `${count} talent${s(count)} of ${heroes} heroes changed for the last time in this patch. Descriptions are the game's current ones.`,
  },
};

export const PUBLIC_COPY: Record<PublicLocale, Copy> = { fr, en };
export type PublicCopy = Copy;
