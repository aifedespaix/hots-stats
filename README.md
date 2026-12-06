<div align="center">

<img src="apps/web/public/favicon.svg" alt="" width="84" height="84">

# HotS Analytics

**Retrouve le moment où ta partie a basculé.**

Un tableau de bord de statistiques pour *Heroes of the Storm*, alimenté automatiquement par tes replays.
Un daemon Windows lit tes `.StormReplay`, l'API les range, le site te dit ce que tu en tires.

[![CI](https://github.com/aifedespaix/hots-stats/actions/workflows/ci.yml/badge.svg)](https://github.com/aifedespaix/hots-stats/actions/workflows/ci.yml)
![Bun](https://img.shields.io/badge/Bun-1.3-f9f1e1?logo=bun&logoColor=black)
![Nuxt](https://img.shields.io/badge/Nuxt-4-00dc82?logo=nuxt&logoColor=white)
![Hono](https://img.shields.io/badge/Hono-API-e36002?logo=hono&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Drizzle-4169e1?logo=postgresql&logoColor=white)
![Python](https://img.shields.io/badge/Daemon-Python-3776ab?logo=python&logoColor=white)

<br>

<img src="docs/screenshots/landing.webp" alt="La page d'accueil : une vraie partie rejouée sur une chronologie, niveaux d'équipe, morts et structures détruites." width="880">

</div>

> Les captures de ce document viennent d'un compte de démonstration alimenté par des replays de test
> (les BattleTags y sont fictifs).

## Sommaire

- [Ce que ça fait](#ce-que-ça-fait)
- [Fonctionnalités](#fonctionnalités)
- [Comment ça marche](#comment-ça-marche)
- [Des chiffres auxquels on peut se fier](#des-chiffres-auxquels-on-peut-se-fier)
- [Démarrage rapide](#démarrage-rapide)
- [Structure du monorepo](#structure-du-monorepo)
- [Commandes](#commandes)
- [Le daemon Windows](#le-daemon-windows)
- [Déploiement](#déploiement)

## Ce que ça fait

Heroes of the Storm enregistre chaque partie dans un fichier de replay, mais n'en tire presque rien.
HotS Analytics les lit à ta place et répond aux questions qu'on se pose après une défaite :

- **Où est-ce que ça s'est joué ?** La chronologie met les niveaux d'équipe, les morts, les structures
  et les objectifs sur une même ligne de temps.
- **Qu'est-ce que je fais de travers, en moyenne ?** Le diagnostic compare tes victoires et tes défaites,
  mesure par mesure, avec sa marge de bruit pour ne pas conclure sur trois parties.
- **Qui et quoi je rencontre ?** Héros, cartes, talents, joueurs croisés, face-à-face, draft en direct.

Le replay lui-même ne quitte jamais ton PC : le daemon n'envoie que les statistiques et événements extraits.

## Fonctionnalités

### Un tableau de bord qui te parle de toi

Winrate, forme sur tes 20 dernières parties, dernière session, et ton **chantier n°1** : la mesure sur laquelle
tes victoires et tes défaites s'écartent le plus.

<img src="docs/screenshots/dashboard.webp" alt="Le dashboard : winrate, parties jouées, winrate glissant, chantier numéro un et dernières parties." width="880">

### La chronologie de chaque partie

Niveaux d'équipe, morts, structures détruites et objectifs, avec une lecture à ton rythme. On y retrouve le combat qui a tout changé.

<img src="docs/screenshots/match-timeline.webp" alt="Chronologie d'une partie : niveaux des deux équipes, morts et structures sur une même ligne de temps." width="880">

### Des heatmaps sur la vraie carte

Où tu meurs, où tu fais tes kills, où tu te places. Héros par héros ou pour toute l'équipe, directement sur la carte de la partie.

<img src="docs/screenshots/match-heatmaps.webp" alt="Heatmap des kills et des morts sur la carte Cursed Hollow." width="880">

### Le scoreboard, version utile

Comparatif d'équipe et tableau joueur par joueur : K/A/D, participation aux kills, dégâts par mort, contribution d'XP,
avec des badges pour ce qui ressort de la partie.

<img src="docs/screenshots/match-scoreboard.webp" alt="Scoreboard d'une partie : comparatif d'équipe et statistiques par joueur." width="880">

### Ce qui sépare tes victoires de tes défaites

Le diagnostic repère tes patterns récurrents (premier mort, morts avant 5 minutes, temps passé mort…) et
la page Progression suit ta tendance et tes axes de travail dans le temps.

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/analysis.webp" alt="Diagnostic : patterns récurrents et métriques qui séparent victoires et défaites."></td>
    <td width="50%"><img src="docs/screenshots/progress.webp" alt="Progression : tendance glissante et axes de travail."></td>
  </tr>
</table>

### Héros et cartes

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/heroes.webp" alt="Statistiques par héros : parties, winrate, KDA, participation."></td>
    <td width="50%"><img src="docs/screenshots/maps.webp" alt="Le menu des cartes avec ton winrate sur chacune."></td>
  </tr>
</table>

### Et aussi

| | |
|---|---|
| **Live Draft** | Suit la draft en cours : les deux équipes et les statistiques classées de chaque joueur. |
| **Talents** | Le meilleur build d'un héros, d'une carte ou des deux, avec un winrate conditionnel palier par palier. |
| **Joueurs croisés** | Tous les joueurs rencontrés, alliés ou adversaires, avec votre historique commun et des notes personnelles. |
| **Face-à-face** | Compare-toi à un joueur : playstyle, héros signatures, synergie en duo, contres. |
| **Récap de session** | Le bilan d'une soirée : record, écart à ta moyenne (avec marge de bruit), détail des parties. |
| **Objectifs** | Des cibles mesurables, suivies partie après partie. |
| **Amis & profil public** | Consulte les stats de tes amis après acceptation, ou partage une page publique. |
| **Multi-comptes** | Plusieurs BattleTags (main, smurfs) sur un même compte. |
| **Thèmes** | Sombre, clair et contrasté. |

## Comment ça marche

```mermaid
flowchart LR
    R[("Replays .StormReplay<br/>sur ton PC")] --> D["Daemon Windows<br/>(Python, heroprotocol)"]
    D -- "stats extraites<br/>POST /ingest (token perso)" --> A["API<br/>Hono sur Bun"]
    A --> P[("PostgreSQL<br/>Drizzle")]
    P --> A
    A -- "session Google / Battle.net" --> W["Site<br/>Nuxt + Nuxt UI"]
    U([Toi]) --> W
```

1. **Le daemon** surveille ton dossier de replays, parse chaque nouvelle partie localement et envoie le résultat.
   Il vit dans la barre des tâches, s'installe via un `Setup.exe` (Velopack) et se met à jour depuis les releases GitHub.
2. **L'API** valide le payload, le range en base et sert les statistiques. Deux authentifications distinctes :
   cookie de session pour le site, *Personal Access Token* pour le daemon.
3. **Le site** (Nuxt) affiche tout ça. La page d'accueil est **générée statiquement** (SSG) pour le référencement ;
   le reste de l'application est rendu côté serveur, derrière la connexion.

On peut aussi envoyer des replays à la main, par glisser-déposer, depuis la page Upload.

## Des chiffres auxquels on peut se fier

Un outil de statistiques ne vaut que si ses chiffres sont justes. Le pipeline est construit autour de ça :

- **Les builds inconnus sont mis en quarantaine, pas devinés.** Quand une mise à jour du jeu change le format des
  replays, les parties sont mises de côté, vérifiées contre l'adaptateur par défaut, puis importées (ou un adaptateur
  dédié est écrit).
- **Un décodage incohérent est refusé.** Si un replay est plus récent que les décodeurs embarqués, le parseur vérifie
  la cohérence du résultat avant d'envoyer quoi que ce soit.
- **Les replays de référence sont des tests de bout en bout.** Chaque replay d'exemple passe par `POST /ingest`,
  est relu via l'API et comparé à son snapshot : un écart parseur ↔ stockage ↔ lecture fait échouer la CI.
- **Un retour d'erreurs structuré.** Les échecs du daemon remontent à l'API, sont regroupés par signature et par
  version, et déclenchent des alertes (webhook Slack/Discord) sur les nouvelles erreurs ou les pics.
- **Des versions pilotées par les données.** Chaque release du daemon sort d'abord en bêta ; elle n'est promue en
  stable que si la comparaison avec la version précédente (erreurs par joueur actif, nouvelles signatures)
  le permet, et une bêta défaillante peut être retirée.
- **Une ingestion qui ne fait pas confiance au client.** Corps et champs bornés, remplacement d'une partie réservé à
  son uploadeur d'origine ou à un joueur de la partie, écritures concurrentes sérialisées.

Les détails (versions minimales, quarantaine, release gate, retrait) sont dans [`CLAUDE.md`](CLAUDE.md).

## Démarrage rapide

Prérequis : [Bun](https://bun.sh) ≥ 1.3 et Docker (pour PostgreSQL).

```bash
bun install

cp apps/api/.env.example apps/api/.env      # renseigner SESSION_SECRET, GOOGLE_CLIENT_ID/SECRET, etc.
cp apps/web/.env.example apps/web/.env

bun run docker:dev:up                       # PostgreSQL local
bun run --filter './packages/db' migrate    # applique les migrations
bun run --filter './packages/db' seed       # héros et cartes
```

```bash
bun run dev:api                             # http://localhost:3001
bun run dev:web                             # http://localhost:3000
```

Ouvre `http://localhost:3000` : tu arrives sur la page d'accueil. La connexion passe par Google (et Battle.net si
ses identifiants sont configurés, voir `.env.example`).

> `NUXT_PUBLIC_SITE_URL` (optionnel) renseigne l'URL publique du site pour le lien canonique de la page d'accueil.

## Structure du monorepo

```
apps/web               Nuxt 4 (SSR) + Nuxt UI, Pinia, Chart.js. Landing prerendue (SSG).
apps/api               Hono sur Bun : auth, ingestion, statistiques, administration.
packages/db            Schéma Drizzle et client PostgreSQL.
packages/shared-types  Contrats partagés daemon / API / web (ReplayPayload…).
packages/config        Configuration TypeScript partagée.
daemon-python          Application Windows : watchdog + heroprotocol, build Nuitka + Velopack.
.github/workflows      CI, build et publication du daemon, veille heroprotocol.
```

## Commandes

| Commande | Effet |
|---|---|
| `bun run dev` | Lance l'API et le site en parallèle |
| `bun run typecheck` | Vérification de types de chaque workspace |
| `bun run test` | Tests de chaque workspace (les tests DB de l'API ont besoin de `DATABASE_URL`) |
| `bun run test:db:up` | PostgreSQL local avec une base de test migrée et seedée |
| `bun run build` | Build de chaque workspace |
| `bun run db:studio` | Drizzle Studio |
| `bun run promote-admin <email>` | Donne le rôle admin à un compte |
| `bun run check-build <buildId>` | Vérifie un build de jeu inconnu mis en quarantaine |

## Le daemon Windows

Dans `daemon-python/` (environnement Python séparé) :

```bash
pip install -e ".[dev]"
pytest -q                          # tests
python -m src.main                 # application de barre des tâches
python -m src.main --resync        # renvoie tous les replays présents sur le disque, puis quitte
```

Les releases sont publiées sur GitHub comme **pré-releases** (canal bêta), puis promues en stable via le workflow
`promote-daemon.yml`. Voir [`daemon-python/README.md`](daemon-python/README.md).

## Déploiement

HotS Analytics tourne en auto-hébergé sur un Raspberry Pi (arm64) piloté par Dokploy : le backend (API + PostgreSQL)
et le frontend sont deux applications séparées. Tout est décrit dans [`DEPLOYMENT.md`](DEPLOYMENT.md).

---

<sub>Projet de fans, non affilié à Blizzard Entertainment. Heroes of the Storm est une marque de Blizzard Entertainment, Inc.</sub>
