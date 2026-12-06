# Pages publiques & SEO

## Audit (avant ce chantier)

| # | Constat | Gravité |
|---|---|---|
| 1 | `/` redirigeait tout visiteur anonyme vers `/login` : **la page d'accueil n'était pas indexable** et le site n'avait aucun contenu visible sans compte. | Bloquant |
| 2 | Toutes les pages de stats étaient derrière `middleware: "auth"` (`robots: noindex`). Seul `/u/:handle` était public. | Bloquant |
| 3 | Pas de `sitemap.xml`, pas de `robots.txt`. | Élevée |
| 4 | `og:image` / `twitter:image` en chemins **relatifs** (`/og/index.png`) : ignorés par Google, Discord, X, Facebook... Pas de `og:url`. | Élevée |
| 5 | Aucune balise `<link rel="canonical">`. | Moyenne |
| 6 | Aucune donnée structurée (JSON-LD). | Moyenne |
| 7 | `/login` en `index, follow` : page sans contenu en concurrence avec l'accueil sur le nom du site. | Faible |
| 8 | Descriptions des talents chargées uniquement côté client (au survol) : invisibles pour les moteurs. | Moyenne (pour les pages héros) |
| 9 | Points déjà bons : SSR Nuxt, `<html lang="fr">`, `titleTemplate`, un `<h1>` par page, images avec `alt`, polices auto-hébergées. | - |

## Ce qui a été fait

**Pages publiques (layout `public`, aucune donnée personnelle, agrégats uniquement)**

| URL | Contenu | Indexée |
|---|---|---|
| `/` | Landing pré-rendue (SSG) ; section « Jette un œil à la méta, sans compte » et liens de pied de page vers `/meta`. Le dashboard est sur `/dashboard`. | oui |
| `/meta` | Vue d'ensemble : parties, joueurs, héros joués, durée moyenne, héros les plus joués, meilleurs winrates (Wilson, min. 20 parties), répartition par mode. | oui |
| `/meta/heros` | Tier list : winrate, popularité (% des parties), KDA, participation aux kills, tri/recherche/filtre rôle. | oui |
| `/meta/heros/:slug` | Fiche héros : stats, build le plus joué (+ code de build), **arbre de talents avec descriptions FR rendues côté serveur**, matchups, winrate par carte, héros du même rôle (maillage interne). | oui (même à 0 partie : les talents suffisent) |
| `/meta/heros/:slug/contre/:adversaire` | « Alarak contre Anduin » : winrate, KDA et participation aux kills du héros face à cet adversaire, écart à son winrate habituel, lien vers le point de vue inverse. Liées depuis la fiche héros (« X contre chaque héros »). | seulement à partir de 20 parties (sinon `noindex`) ; le sitemap ne liste que ces paires-là |
| `/meta/roles/:role` | « Meilleurs tanks / soigneurs / ... » : intro rédigée, podium (Wilson, min. 20 parties), tableau des héros du rôle. Slugs FR : `tank`, `bagarreur`, `assassin-distance`, `assassin-melee`, `soigneur`, `soutien`. | oui |
| `/meta/patchs`, `/meta/patchs/:patch` | Talents modifiés à chaque patch (dernière modification de chaque talent, champ `changedIn`), héros par héros, avec la description FR. `public/data/talent-changes.json`, régénéré par la synchro des talents (`build:talent-changes`). La fiche héros marque chaque talent « modifié au patch X » avec un lien. | oui |
| `/meta/cartes` | Toutes les cartes : parties, durée moyenne. | oui |
| `/meta/cartes/:mapId` | Meilleurs héros en classé sur la carte (borne de Wilson, min. 10 parties). | oui si au moins une partie, sinon `noindex` |
| `/u/:handle` | Profil partagé (inchangé, passé sur le layout public). | oui, mais pas dans le sitemap |
| `/login` | Ajout d'un lien vers `/meta`. | `noindex, follow` |
| `/en/meta/...` | **Version anglaise** de toute la section méta : `/en/meta`, `/en/meta/heroes[/:slug[/vs/:opponent]]`, `/en/meta/roles/:role` (slugs EN : `tank`, `bruiser`, `ranged-assassin`, `melee-assassin`, `healer`, `support`), `/en/meta/maps[/:mapId]`, `/en/meta/patches[/:patch]`. Mêmes fichiers de pages (routes dupliquées par le hook `pages:extend` de `nuxt.config.ts`), textes dans `app/utils/publicI18n.ts`, talents en anglais. `/en` redirige (301) vers `/en/meta`. | comme leur jumelle FR |

Filtre de mode (`?mode=ranked|quickmatch|aram`) en liens `rel="nofollow"` ; chaque variante filtrée déclare la page non filtrée en canonical (pas de contenu dupliqué).

Pages volontairement **non** publiées : historique et détail des parties (`/matches/:id` contient les BattleTags des 10 joueurs, qui n'ont pas consenti), joueurs, amis, face-à-face, progression, diagnostic, draft.

**API** : `GET /public/meta/{overview,heroes,heroes/:id,maps,maps/:id,sitemap}` (`apps/api/src/routes/public.ts`, `services/public-meta.service.ts`), non authentifiées, sans BattleTag ni id de partie (vérifié par `routes/public.test.ts`), cache mémoire 5 min + `Cache-Control: public`, ids validés (slug) avant toute requête.

**Technique SEO**
- `useSiteSeo()` (`app/composables/useSiteSeo.ts`) : title, description (tronquée à ~158 car.), canonical absolu, `og:url`, `og:image` absolu (+ dimensions pour les cartes `/og/*`), Twitter card, `robots` (`max-image-preview:large`).
- `useJsonLd()` : `WebSite` + `Organization` sur l'accueil, `BreadcrumbList` sur toutes les pages méta (+ fil d'Ariane visible).
- `/sitemap.xml` dynamique (`apps/web/server/routes/sitemap.xml.ts`) : accueil, sections méta, chaque héros et chaque carte jouée, avec `lastmod` = dernière partie.
- `/robots.txt` dynamique : `Disallow` sur toutes les sections privées, lien vers le sitemap ; `NUXT_PUBLIC_SITE_INDEXABLE=false` => `Disallow: /` et tout en `noindex` (préprod).
- Images OG générées pour `/meta`, `/meta/heros`, `/meta/cartes` (`bun run generate:og`), et une carte de partage 1200x630 par héros et par carte (`public/og/heros/`, `public/og/cartes/`, `bun run --filter './apps/web' generate:og-entities`, à relancer quand un héros ou une carte sort : liste dans `packages/db/src/catalog.ts`).
- Footer avec liens internes et mention « non affilié à Blizzard ».
- **Bilingue** : chaque page méta déclare ses deux versions (`<link rel="alternate" hreflang="fr|en|x-default">`, x-default = FR), `og:locale` / `og:locale:alternate`, `<html lang>` ; le sitemap liste les deux langues avec leurs `xhtml:link` ; un sélecteur FR/EN dans l'en-tête et le pied de page renvoie vers la même page dans l'autre langue. La landing et le dashboard restent en français (la landing pointe vers `/en/meta`).

## Core Web Vitals (Lighthouse 12, mobile simulé, build de prod en local)

| Page | Perf. avant | Perf. après | LCP avant -> après | FCP avant -> après | CLS | SEO | Accessibilité |
|---|---|---|---|---|---|---|---|
| `/` (pré-rendue) | 58 | 82 | 11,6 s -> 4,3 s | 7,5 s -> 2,4 s | 0 | 100 | 100 |
| `/meta` | 56 | 68 | 12,3 s -> 5,7 s | 10,0 s -> 4,4 s | 0,03 | 100 | 92 -> 100 |
| `/meta/heros` | 56 | 66 | 11,4 s -> 5,4 s | 9,0 s -> 4,1 s | 0 | 100 | 93 -> 96 |
| `/meta/heros/alarak` | 56 | 58-68 | 12,2 s -> 5,0 s | 11,4 s -> 4,4 s | 0 | 100 | 92 -> 96 |

(Mesures locales, sans CDN : les scores bougent de ±10 d'un passage à l'autre.) Corrections :
- **Compression** : rien n'était compressé côté Nuxt (~900 Kio de trop sur une fiche héros). `nitro.compressPublicAssets` sert des copies brotli/gzip des JS/CSS/JSON (CSS 263 -> 27 Kio), et `server/plugins/compress-html.ts` compresse le HTML rendu côté serveur (fiche héros 141 -> 25 Kio). Un proxy qui compresse aussi (Cloudflare, Traefik) laisse passer une réponse déjà encodée.
- **Polices** : les 4 graisses de Bw Modelica utilisées sont servies en WOFF2 (75 -> 36 Kio chacune), OTF en repli.
- **Cache** : `/fonts`, `/images`, `/og`, `/screens` (noms non hachés) en cache navigateur 7 jours (`routeRules`) ; `/_nuxt` l'était déjà (immutable).
- **Accessibilité** : contraste de l'onglet/lien actif des pages publiques, nom accessible du logo et du sélecteur de langue, avatars décoratifs (`alt=""`) à côté du nom du héros.

Reste (hors pages publiques) : ~200 Kio de JS préchargés par Nuxt/Nuxt UI sur chaque page, avatars PNG (une conversion WebP/AVIF ferait gagner ~120 Kio sur `/meta/heros`), contraste de `text-muted` et du sélecteur de langue des talents (tokens globaux du thème). À revérifier en prod avec PageSpeed Insights, qui donne aussi les données réelles (CrUX) une fois le trafic suffisant.

## À faire en production (hors code)

1. **Définir `NUXT_PUBLIC_SITE_URL`** (ex. `https://mondomaine.fr`) sur le frontend, sinon canonical/sitemap pointent vers `http://localhost:3000`.
2. **Google Search Console** (et Bing Webmaster Tools) : vérifier le domaine, soumettre `https://<domaine>/sitemap.xml`, puis suivre « Pages » et « Améliorations > Fils d'Ariane ».
3. Tester une fiche héros dans le [test des résultats enrichis](https://search.google.com/test/rich-results) et un partage dans Discord pour valider l'aperçu.
4. Rediriger en 301 les variantes de domaine (`www` <-> nu, `http` -> `https`) vers une seule origine.

## Pistes suivantes

- **Volume de données** : avec peu de parties, winrates et matchups sont bruités (les seuils minimums et la mention « échantillon faible » limitent la casse). Le SEO des fiches héros repose d'abord sur les talents en français ; plus il y aura de parties, plus les pages auront de valeur.
- Les images de partage (`/og/*`) restent en français sur les pages anglaises.
