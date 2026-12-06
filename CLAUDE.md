# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

HotS Analytics: a Heroes of the Storm stats-tracking app. A Windows daemon (Python) parses local
`.StormReplay` files and POSTs the extracted stats to an API (Hono/Bun); a Nuxt frontend renders
them. Monorepo managed with Bun workspaces.

- **`apps/web`** — Nuxt (SSR) + Nuxt UI, Pinia, Chart.js. `/` is the public **landing page**, prerendered
  at build time (SSG: `routeRules` + `nitro.prerender` in `nuxt.config.ts`, `crawlLinks: false`, so nothing
  session-dependent is ever rendered at build); it must not read the session during render -- a signed-in
  visitor is sent to `/dashboard` client-side after hydration. The dashboard lives at `/dashboard`; every other
  route is server-rendered, behind the `auth` middleware except the public pages (`/meta/*`, `/u/:handle`,
  see "Public pages & SEO"). Landing data (the hero timeline) is a static trim of a
  real replay in `app/data/landing-match.ts`; its screenshots are `public/screens/*.webp`.
- **`apps/api`** — Hono on Bun; session-cookie auth for the web app, Personal Access Token
  (Bearer) auth for the daemon.
- **`packages/db`** — Drizzle ORM schema/client for PostgreSQL (`packages/db/src/schema/`).
- **`packages/shared-types`** — Contracts shared between daemon, API, and web (notably
  `ReplayPayload`, the daemon→API ingestion shape).
- **`daemon-python`** — Windows tray app (`watchdog` + `heroprotocol`) that watches the replays
  folder, parses new files, and syncs stats to the API. Ships as a Nuitka-built `.exe`
  packaged with Velopack (`vpk`) into a `Setup.exe` installer plus update packages, and
  self-updates from GitHub Releases via `velopack.UpdateManager`
  (`.github/workflows/build-daemon.yml`). Every release is published as a GitHub **pre-release**
  (beta channel: only daemons with "Canal bêta" ticked, `betaChannelEnabled` in config.json, install
  it -- `updater.py`'s `_beta_update_source`); `.github/workflows/promote-daemon.yml` (manual
  dispatch) turns it into a normal release for every stable daemon, **only if the API's release
  gate says so** (see "Data-driven releases" below; `force: true` overrides). A bad beta is
  retracted (`retract-daemon.yml`, same section).

## Commands

```bash
bun install

bun run docker:dev:up                              # Postgres for local dev
bun run --filter './packages/db' generate           # generate a Drizzle migration from the schema
bun run --filter './packages/db' migrate            # apply migrations
bun run db:studio                                   # Drizzle Studio

bun run dev:api                                     # http://localhost:3001
bun run dev:web                                     # http://localhost:3000
bun run dev                                         # both, in parallel

bun run typecheck                                   # every workspace (tsc / nuxt typecheck)
bun run test                                        # every workspace's tests (needs DATABASE_URL for api DB tests)
bun run test:db:up                                  # local Postgres + migrated/seeded hots_stats_test DB
bun run build                                       # every workspace
```

Per-workspace:

```bash
bun run --filter './apps/api' test                  # bun test; DB-backed suites skip without DATABASE_URL
bun run --filter './apps/web' test                  # nuxt prepare && vitest run
bun run --filter './apps/web' test <path/to.test.ts> # single file

bun run --filter './apps/api' check-build <buildId>  # see "Replay ingestion" below
bun run --filter './apps/api' promote-admin <email>
bun run --filter './apps/api' retract-daemon <version> "<reason>"   # see "Data-driven releases" (--cancel <version> undoes)
```

Daemon (Python, separate venv, run from `daemon-python/`):

```bash
pip install -e ".[dev]"
pytest -q                                           # full suite
pytest tests/test_parser.py -q                      # single file
pytest tests/test_parser.py::test_name -q           # single test
python -m tests.golden_replays                      # regenerate parser golden snapshots (tests/fixtures/replays/)
scripts/lock-deps.sh                                # re-pin requirements/*.txt after editing pyproject deps (needs uv)

python -m src.main                                  # tray app: settings window, then background sync
python -m src.main --resync [path]                  # headless: upload every replay on disk, then exit
```

CI (`.github/workflows/ci.yml`) runs `bun run typecheck` + `bun run build`, `bun run test` (against a
Postgres service, migrated and seeded), and the daemon's `pytest` as separate jobs — there is no repo-wide lint/format command (no ESLint/Biome/Prettier
config at the root).

## Architecture: replay ingestion, adapters, and versioning

This is the part that spans the most files and is easy to get wrong; read this before touching
ingestion, adapters, or either version constant below.

**Flow:** daemon parses a replay (`daemon-python/src/parser.py`) → `POST /ingest`
(`apps/api/src/routes/ingest.ts`, PAT auth) → `ingestReplayPayload`
(`services/replay-ingest.service.ts`) resolves an adapter for the replay's `m_baseBuild` via
`adapters/registry.ts` → the adapter normalizes the raw JSON into `ParsedReplayData`
(`adapters/types.ts`, currently identical to `ReplayPayload`) → `replay-upsert.service.ts` writes
it.

**Unknown builds are quarantined, not rejected.** If `registry.ts` has no custom adapter for a
`baseBuild` and it isn't yet marked verified-compatible with `DefaultAdapter`, the raw payload is
stored in `raw_replays_quarantine` (`quarantine.service.ts`) instead of being parsed. A human runs
`bun run check-build <baseBuild>` (`apps/api/scripts/check-build.ts` →
`build-verification.service.ts`) to test the quarantined payloads against `DefaultAdapter`: if
compatible, the build is marked verified and the queued replays are inserted; if not, a
build-specific adapter must be hand-written and registered in `CUSTOM_ADAPTERS`
(`adapters/registry.ts`) before those replays can be processed.

**Ingestion trust rules** (`POST /ingest` accepts any valid PAT, and every payload field is
client-declared): bodies are capped (`MAX_INGEST_BODY_BYTES`, `routes/ingest.ts`) and the Zod schema
bounds every array/string and every number (`REPLAY_PAYLOAD_LIMITS`, `replay-payload.ts`, sized from
real replays, all <= int4 so no value can 500 on an `integer` column or a `sum()::int`);
`selfBattletag` is only auto-linked when it is a player of the replay; an existing match is only
overwritten by its original uploader or an account linked to one of its players
(`mayOverwriteMatch`, `replay-upsert.service.ts`); concurrent uploads of one game are serialized by
advisory locks inside the upsert transaction; pending quarantine rows are capped per user. Keep these
when touching ingestion -- `replay-ingest.service.test.ts` covers them against a real DB.

**Feedback loop.** The daemon reports its failures to `POST /ingest/errors`; they are upserted per
(user, fingerprint) -- occurrences summed, first/last seen, newest daemon/parser versions kept
(`daemon-errors.service.ts`) -- and triaged at `/admin/errors` (web, admin session), which also
breaks them down per daemon release (`daemon_ingest_error_versions`: occurrences per (error,
daemonVersion), and the fingerprints each release reported *first* -- a regression a release
introduced). An uncaught
API exception is a generic 500 with an opaque `errorId`; the server log line under that id has
user, `replayHash`/`baseBuild` (set via `setErrorLogContext`) and the stack with its `cause`
chain (`lib/error-handler.ts`). `GET /ingest/version` also reports `latestSeenBaseBuild`
(`ingested_builds`). Resolved errors are purged after 90 days (`jobs/daemon-errors-retention.job.ts`), quarantine rows
`processed` for 30 days likewise (`jobs/quarantine-retention.job.ts`; `pending`/`failed` rows are
never purged).

**Alerts.** `jobs/error-alerts.job.ts` (every `ALERT_INTERVAL_MINUTES`, default 15; disabled
unless `ALERT_WEBHOOK_URL` is set) posts to a Slack/Discord-compatible webhook
(`services/error-alerts.service.ts`): new fingerprints and occurrence spikes since its last pass
(`SPIKE_MIN_OCCURRENCES` *and* `SPIKE_MIN_RATIO` of the previous total), and a
`latestSeenBaseBuild` above `LATEST_DAEMON_PROTOCOL_BUILD` (once per build); and release alerts
(`detectReleaseAlerts`, inputs from `loadReleaseSignals`, injectable as `releaseSignals`): a current
beta (seen only on beta-channel daemons, newer than every stable-seen release, not retracted --
`getCurrentBetas`) reporting a new error signature (once per (release, signature); recorded silently
by the baseline pass), the newest beta unpromoted for more than `STALE_BETA_DAYS` (once per release),
and a rise of 426s (`OUTDATED_SPIKE_MIN_RESPONSES` *and* `OUTDATED_SPIKE_RATIO` x the previous 24 h,
once per UTC day). Idempotent: per-key
totals (`error_alert_snapshots`) and one-off deliveries (`alert_deliveries`) only advance once the
webhook accepted the message, inside a transaction holding an advisory lock (several API replicas
are safe); the first pass is a silent `baseline`. DB-tested in `error-alerts.service.test.ts`
(release alerts: `release-gate.service.test.ts`).

**New HotS builds.** A replay newer than every bundled `heroprotocol` decoder is decoded through
the parser's fallback (`_resolve_protocol`); `parse_replay` runs `src/coherence.py` on such
decodes and raises `ReplayIncoherentDecodeError` (a `ReplayParseError`, reported with its
`baseBuild`) rather than upload garbage. The parse retry budget is keyed on PARSER_VERSION *and*
the heroprotocol version (`constants.parse_attempt_key`), so a heroprotocol-only release retries
those replays without a version bump. Since PARSER_VERSION 1.21 the payload carries
`protocolBuild` (the decoder actually used), stored on `matches.protocol_build`;
`/admin/errors` lists stored matches with `protocolBuild != baseBuild` per build pair -- the counts
the weekly issue's procedure uses to decide whether a `MIN_PARSER_VERSION` bump (forced resync) is
worth it after a `heroprotocol` upgrade. `.github/workflows/heroprotocol-watch.yml` opens a weekly
issue with the upgrade procedure when Blizzard tags a newer `heroprotocol`; its step 4 uses
`daemon-python/scripts/compare_fallback.py <replay>...` (fallback vs. exact decode of a replay,
differing `compact_snapshot` fields, exit 1 on a diff, 2 when no exact decoder is bundled).
`LATEST_DAEMON_PROTOCOL_BUILD` (`apps/api/src/constants.ts`, = max of the daemon's
`_protocol_versions.py`, checked by `constants.test.ts`) is reported by `GET /ingest/version`;
`/admin` shows a banner (`GET /admin/errors/new-build`) while `latestSeenBaseBuild` is above it,
with that build's fallback-decoded match count. Daemon releases get their notes (PARSER_VERSION
changelog entry, heroprotocol/decoder build, commits) from `daemon-python/scripts/release_notes.py`.

**Version gates, each bumped only when actually needed** (the first gates daemon *releases*,
not parsed data):
- `MIN_DAEMON_VERSION` (`apps/api/src/constants.ts`) vs. the daemon's `APP_VERSION` (sent as
  `X-Daemon-Version` on every request; a request without it is `LAST_HEADERLESS_DAEMON_VERSION`).
  Below it `POST /ingest` answers 426 `{code: "daemon_outdated", minDaemonVersion}` (also reported by
  `GET /ingest/version`): the daemon's `DaemonOutdatedError` holds the scheduler's queue
  (`blocked == "outdated"`) without spending a retry or recording an error, tells the player in the
  tray, and forces a Velopack update check (`app.py`'s `_on_daemon_outdated`). Bump only for a
  release that makes older uploads harmful, and only to a release already **promoted to stable**
  (stable daemons never see betas); check `/admin/releases`' what-if first (installs/players it would
  block). `constants.test.ts` keeps it <= the daemon's `APP_VERSION` and
  the header name in sync.
- `MIN_PARSER_VERSION` (`apps/api/src/constants.ts`) vs. the daemon's `PARSER_VERSION`
  (`daemon-python/src/constants.py`, changelog in comments above it) — `GET /ingest/version`
  reports the API's current minimum; the daemon's `SyncState.invalidate_stale()` drops its
  "already synced" record for anything below it so those replays get reparsed and re-uploaded.
  Bump `MIN_PARSER_VERSION` when a parsing/schema change means previously-synced replays should be
  reprocessed.
- `MIN_RELIABLE_STATS_PARSER_VERSION` (stricter, separate) marks whether a *stored* match's
  combat stats are trustworthy at all — `GET /matches/:id` uses it to flag `statsReliable: false`
  so the web app can warn instead of presenting corrupted numbers as fact. A flagged match only
  self-heals if its owning player's daemon resyncs it (needs the replay file still present
  locally).

**End to end.** `apps/api/src/e2e/golden-replays.e2e.test.ts` (DB) uploads every
`daemon-python/tests/fixtures/replays/*.payload.json` through `POST /ingest`, reads it back with
`GET /matches/:id` and compares it with the replay's golden `*.snapshot.json` (plus the payload's
other per-player stats and talents): a parser <-> storage <-> read mismatch fails CI. Fixtures with a
full payload are `FULL_PAYLOAD_FIXTURES` in `daemon-python/tests/golden_replays.py`.

When a stats-correctness bug is reported, use the `replay-stats-triage` skill rather than
debugging from scratch — it encodes this whole flow plus the guardrail/fix convention.

## Data-driven releases: installed base, release gate, retraction

**Installed base.** Every daemon request carries `X-Daemon-Version` and `X-Daemon-Channel`
(`stable`/`beta`, `api_client.py`'s `daemon_headers` / `_ChannelHeader`; header names checked by
`constants.test.ts`). The PAT middleware (`middleware/auth-token.ts`) stores the last version/channel
seen per token (`personal_access_tokens.last_daemon_*`) and a per-(token, version) history
(`daemon_version_sightings`, first/last seen) -- **throttled**: nothing is written while the stored
state is younger than `DAEMON_SIGHTING_THROTTLE_MINUTES` and unchanged (`planTokenUse`,
`services/daemon-fleet.service.ts`); a new version/channel is written at once. Requests without the
version header only touch `last_used_at` (same throttle). Every 426 `POST /ingest` serves is counted
per hour and version (`daemon_outdated_responses`). `/admin/releases` (web,
`routes/admin-releases.ts`) shows active installs/players per version and channel
(`ACTIVE_DAEMON_WINDOW_DAYS`), how many a hypothetical `MIN_DAEMON_VERSION` would block (header-less
installs judged as `LAST_HEADERLESS_DAEMON_VERSION`, like the 426 gate), recent 426s, the current
betas and the retractions. Check it before bumping `MIN_DAEMON_VERSION`.

**Release gate.** `GET /_internal/releases/compare?beta=X&stable=Y` (`routes/internal-releases.ts`,
`services/release-gate.service.ts`, verdict in `lib/release-gate.ts`'s pure `evaluatePromotion`)
compares a beta with the previous stable: exposure (since the first sighting of the beta), distinct
beta players, error occurrences per active player over the **same window** for both
(`daemon_error_daily_counts`, written by `recordDaemonError` next to `daemon_ingest_error_versions`),
and new error **signatures** (errorType + digit-normalised message, i.e. the fingerprint without its
replay hash) that no numerically older release ever reported. Thresholds are the `PROMOTION_*`
constants (`constants.ts`, tested in `release-gate.test.ts`). `/_internal/releases/*` is GET-only and
also accepts `INTERNAL_READONLY_SECRET` (`internalReadOnlySecret`; mounted before `/_internal` so it
answers first); `promote-daemon.yml` calls it with the repository variable `HOTS_API_URL` and secret
`HOTS_API_READONLY_SECRET`, writes the comparison to the job summary, and fails unless
`verdict.promotable` -- `force: true` promotes anyway. `/admin/releases` runs the same comparison.

**Retrait d'une bêta** (a beta that crashes, corrupts stats or reports new errors):
1. Retract it in the API: `/admin/releases` › Retirer (or `bun run retract-daemon <version> "<reason>"`).
   `GET /ingest/version` then lists it in `retractedDaemonVersions` (`daemon_release_retractions`).
2. Run `retract-daemon.yml` (tag): it refuses a non-prerelease, checks the API lists the version
   (read-only secret; so step 1 can't be skipped and beta testers can't be stranded), then turns the
   GitHub Release into a **draft** -- out of the Velopack feed, reversible by un-drafting.
3. Daemons (`updater.py` retraction section, `app.py`'s `_refresh_retractions`, every 10 min): a
   daemon whose **own** version is retracted notifies the player and checks the *stable* feed with
   Velopack `AllowVersionDowngrade` -> back to the latest stable (installed if auto-update is on,
   offered otherwise). Downgrades are allowed **if and only if** the running version is retracted
   (`_check_for_update` refuses any other `IsDowngrade`), and no daemon ever installs a retracted
   version, even one still in the feed. An API without the field changes nothing.
4. Fix forward: push the fix (a newer beta) and promote that one. A retraction doesn't hold uploads:
   if the bad beta uploaded wrong data, that is a `PARSER_VERSION`/`MIN_PARSER_VERSION` matter
   (`replay-stats-triage`), or `MIN_DAEMON_VERSION` once the fix is promoted to stable.
Retracting a *stable* release is refused (stable daemons have nothing older in the stable feed): fix
forward. Deleting the retraction (`--cancel`, or "Annuler le retrait") undoes step 1.

## Talent data (names FR/EN, descriptions, build codes)

Talents are stored as the replay's key (`talent_picks.talent_id`, e.g. `StitchesHungryforMore`).
Everything the web shows about them is static data, kept current **automatically** by
`.github/workflows/talent-data-sync.yml` (daily: `sync-talent-details.ts --if-newer` regenerates only
when heroes-data2 has a newer live build, runs the web tests, pushes to main; `/admin` shows a notice
while uploaded games' `latestSeenBaseBuild` is above the data's build, `talentDataNotice`). By hand:
`bun run --filter './apps/web' sync:talents`: `scripts/sync-talents.ts` (heroespatchnotes/heroes-talents:
English name + icon -> `app/data/talent-catalog.json`) then `scripts/sync-talent-details.ts`
(HeroesToolChest heroes-data / heroes-data2, extracted from the game files): per hero
`public/data/talents/<hero>.json` (FR/EN names and descriptions as safe HTML, cooldown/cost, each
talent's position in its tier, `changedIn` = live build it last changed in, compared over every live
build since 2.51) and the bundled `app/data/talent-index.json` (hero name -> file, French names,
`version`, `trackedSince`). Only the latest live build is described: `talentVersionStatus`
(`app/utils/talentData.ts`) compares a match's `gameVersion` (`GET /matches/:id`) with `changedIn` to
warn "changed since this game" / "retired". In-game build codes are `[T` + one digit per tier (the
talent's 1-based `sort`, 0 = none) + `,` + the hero's `hyperlinkId` + `]` (`encodeTalentBuild` /
`decodeTalentBuild`), computed with current positions. UI: `TalentPopover`/`TalentTooltipCard`
(hover or tap), `UiTalentLabel`, `TalentBuildCodeButton`; talent names follow the site language (`useTalentLanguage` = `useAppLocale`); used in the match recap, the talent analyzer (copy and
paste build codes), the hero page's full talent tree and `/analysis`.

## Public pages & SEO

Anonymous visitors get a public, indexable site (`docs/seo.md` has the audit and the rationale):
the prerendered landing (`/`, see above) links into the `/meta` section, which (`/meta`, `/meta/heros[/:slug]`,
`/meta/heros/:slug/contre/:opponent` (noindex under `PUBLIC_META_MIN_GAMES`), `/meta/cartes[/:mapId]`, `/meta/roles/:role`, `/meta/patchs[/:patch]` (`public/data/talent-changes.json`, rebuilt by
`sync-talent-details.ts` via `scripts/build-talent-changes.ts`) (`utils/publicRoles.ts`), layout `public`) reads `GET /public/meta/*` (`routes/public.ts`,
`services/public-meta.service.ts`) through `usePublicApi` (no cookie, no header mode/account filter).
Those endpoints return **aggregates only** -- never a BattleTag, user or match id (`routes/public.test.ts`
checks it); keep it that way, and never make per-match or per-player pages public. Every public page
calls `useSiteSeo` (canonical, absolute og:url/og:image, robots, hreflang) and `useJsonLd`; `?mode=` variants
canonicalise to the unfiltered page. The `/meta` section is bilingual: `/en/meta/...` (translated segments,
`heroes`/`vs`/`maps`/`patches`, English role slugs) is generated from the same page files by the `pages:extend`
hook in `nuxt.config.ts`; the language comes from the URL (`usePublicI18n`), copy and paths live in
`app/utils/publicI18n.ts` (French is the reference; `seo.test.ts` checks both have the same keys) -- never hard-code
text or a `/meta/...` path in a public page or component, use `t` / `paths`. `/sitemap.xml` and `/robots.txt` are Nitro routes
(`apps/web/server/routes/`) built from `app/utils/seo.ts` (add a new private section to
`PRIVATE_PATH_PREFIXES`). Hero/map share cards are static JPEGs (`scripts/generate-og-entities.ts`, from `packages/db/src/catalog.ts`, the
hero/map list `seed.ts` inserts): re-run `generate:og-entities` when a hero or map ships. Needs `NUXT_PUBLIC_SITE_URL` in production; `NUXT_PUBLIC_SITE_INDEXABLE=false`
noindexes a staging deployment.

## Language (FR / EN, whole site)

One language for everything: `useAppLocale` (`app/composables/useAppLocale.ts`) -- from the URL on `/meta/*` and
`/en/meta/*` (SEO: one URL per language), from the `lang` cookie everywhere else (the `/meta` pages keep the cookie
in step, client-side only). `UiLocaleSwitcher` in the dashboard header; the public layout keeps its crawlable
`hreflang` link. Hero/map names are English in the API and DB: `localizeGameNames` (`app/utils/gameNames.ts`) turns
them into the visitor's language where data enters the app (`useApiFetch` / `usePublicApi` via
`withLocalizedNames`), so screens just print `heroName` / `mapName`; roles go through `useHeroRoleName`, talents
through `formatTalentName`. French hero names: `app/data/hero-names.json` (`scripts/build-hero-names.ts`, run by the
talent sync); French map names: `MAP_NAMES_FR` in `gameNames.ts` (add a map there when one ships; a test checks the
catalog). **Search must match every language**: use `gameNameMatches(name, query)` for list filters,
`gameNameAliases` for command-palette keywords, and `aliases: gameNameSearchText(name)` + `filter-fields` on a
`USelectMenu` of heroes/maps. Interface copy: the public pages use `publicI18n.ts`; the dashboard writes French in the source and translates through
`$tr("français", {param})` in templates / `useT()` in scripts (`Tr`/`identityTr` for pure utils), looked up in `UI_EN`
(`app/utils/uiEn.ts`, key = the French text, `#ctx` suffix to disambiguate; a missing key falls back to French).
`uiTranslations.test.ts` fails when a `$tr`/`tr` literal has no English entry -- add the key when you add copy. Admin pages stay French.

## Auth

Two separate schemes on the same API: session cookie (`middleware/auth-session.ts`) for the web
dashboard, Personal Access Token / Bearer (`middleware/auth-token.ts`) for the daemon. Don't mix
them up when adding a route — pick based on which caller will hit it.

## graphify

This project has a knowledge graph at graphify-out/ with god nodes, community structure, and cross-file relationships.

Rules:
- For codebase questions, first run `graphify query "<question>"` when graphify-out/graph.json exists. Use `graphify path "<A>" "<B>"` for relationships and `graphify explain "<concept>"` for focused concepts. These return a scoped subgraph, usually much smaller than GRAPH_REPORT.md or raw grep output.
- If graphify-out/wiki/index.md exists, use it for broad navigation instead of raw source browsing.
- Read graphify-out/GRAPH_REPORT.md only for broad architecture review or when query/path/explain do not surface enough context.
- After modifying code, run `graphify update .` to keep the graph current (AST-only, no API cost).
