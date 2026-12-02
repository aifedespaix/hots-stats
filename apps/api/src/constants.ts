/**
 * Bump whenever the API's behavior changes in a way that's worth surfacing
 * to the daemon (shown in its settings window, see `GET /ingest/version`).
 * Independent from `apps/api/package.json`'s version, which nothing reads.
 */
export const API_VERSION = "1.1.0";

/**
 * The minimum daemon `PARSER_VERSION` (`daemon-python/src/constants.py`)
 * the API currently wants ingested. Bump this alongside a schema/parsing
 * change that means previously-synced replays should be reprocessed by
 * every daemon: `GET /ingest/version` reports it, and the daemon's
 * `SyncState.invalidate_stale()` drops its local "already synced" record
 * for anything below it, so those replays get reparsed and re-uploaded on
 * the next run instead of being skipped as already up to date. Leave
 * unchanged for a daemon release that doesn't touch the payload shape.
 */
// Bumped to 1.10 (2026-08): `UNIT_TYPE_HERO_OVERRIDES` was missing six
// heroes whose internal codename shares no prefix with their display name
// (see that constant's changelog entry) -- a non-ARAM match with one of
// them could have silently stored the wrong hero via the less-reliable
// `HeroAttributeId` fallback. Forces a resync of any already-stored match
// that hit that path, for players whose daemon updates and still has the
// replay file locally.
// Bumped to 1.16 (2026-09): the daemon had never emitted a single
// timeline.structureEvents[] entry, so every stored match is missing its
// structure history. Only a daemon this new can produce it, which makes this an
// explicit resync of the whole backlog rather than an optional extra.
// Bumped to 1.20 (2026-12): the parser read the *first* of several
// `SScoreResultEvent`s (a mid-match snapshot) instead of the last (the final
// score screen) -- ~30% of replays in `debug/` have several, so a large share
// of stored matches hold partial mid-game stats. See PARSER_VERSION 1.20.
export const MIN_PARSER_VERSION = "1.20";


/**
 * Below this `parserVersion`, a stored match's combat stats
 * (kills/deaths/assists/damage/healing/experience) are known to be
 * potentially wrong -- not just "could use a new field" like
 * `MIN_PARSER_VERSION` above. See `daemon-python/src/constants.py`'s
 * `PARSER_VERSION` changelog, 1.6 and 1.7: a player-index desync in
 * `_apply_score_event` could stick an entire stat column at 0 for every
 * player, or duplicate one player's value onto several others.
 *
 * `GET /matches/:id` uses this to mark a match `statsReliable: false` in
 * its response so the web app can warn the viewer instead of presenting
 * corrupted numbers as fact -- a match only self-heals once its owning
 * player's daemon resyncs it (needs the replay file still present locally
 * and a daemon build new enough to have the fix), which isn't guaranteed
 * to ever happen for an inactive player or a deleted replay file.
 */
export const MIN_RELIABLE_STATS_PARSER_VERSION = "1.7";

/**
 * The site owner's account -- every brand new signup gets auto-friended
 * with it (see `friendships.service.ts#createDefaultFriendship`) so new
 * users immediately see what the friends feature does. Removable like any
 * other friendship; only applied once, at account creation.
 */
export const DEFAULT_FRIEND_USER_ID = "8732db6d-0749-4edf-85a6-e23212a24b86";

/**
 * Oldest `heroprotocol` the daemon may run with, announced by `GET /ingest/version`
 * (`minHeroprotocolVersion`). Bump by hand ONLY when a replay build needs a protocol file the
 * currently shipped daemon lacks -- builds the existing decoder reads fine just need
 * `bun run check-build`, never this. A daemon below it holds its backlog and self-updates
 * (daemon-python/src/dependency_guard.py). Same value as `HEROPROTOCOL_VERSION` in
 * daemon-python/src/constants.py until that happens.
 */
export const MIN_HEROPROTOCOL_VERSION = "2.55.15.96477";

/**
 * Build of the newest `heroprotocol` decoder bundled by the latest *published* daemon: the max of
 * `KNOWN_PROTOCOL_BUILDS` in daemon-python/src/_protocol_versions.py (`constants.test.ts` fails
 * if they drift; a push of that file to main publishes a daemon via build-daemon.yml -- on the beta
 * channel until promote-daemon.yml promotes it -- so the repository and the latest release agree). A replay build above it is decoded through the
 * parser's protocol fallback by every up-to-date daemon. Reported by `GET /ingest/version`
 * (`latestDaemonProtocolBuild`) and compared with `latestSeenBaseBuild` by
 * `GET /admin/errors/new-build` (the banner on /admin). Update together with the daemon's
 * `heroprotocol` upgrade (procedure: daemon-python/scripts/check_heroprotocol_release.py).
 */
export const LATEST_DAEMON_PROTOCOL_BUILD = 96477;

/**
 * Oldest daemon release (`APP_VERSION` in daemon-python/src/constants.py, the Velopack version) that
 * `POST /ingest` accepts. Announced by `GET /ingest/version` (`minDaemonVersion`); an older daemon
 * gets `426 Upgrade Required` (`code: "daemon_outdated"`, see routes/ingest.ts), holds its queue
 * without spending a retry, and forces a Velopack update check (daemon-python/src/app.py's
 * `_on_daemon_outdated`). The daemon sends its version in the `X-Daemon-Version` header
 * (`DAEMON_VERSION_HEADER`); a request without it is from a daemon at most
 * `LAST_HEADERLESS_DAEMON_VERSION`.
 *
 * Bump by hand ONLY when a daemon release fixes something that makes older uploads harmful or
 * useless (a payload bug MIN_PARSER_VERSION alone can't catch, an ingestion protocol change) --
 * never for a routine release. Set it to a release that is already **promoted to stable** (a
 * non-prerelease GitHub Release, see .github/workflows/promote-daemon.yml): stable-channel daemons
 * never see beta releases, so a beta-only minimum would leave them blocked with nothing to update
 * to. `constants.test.ts` checks it never exceeds the daemon's current `APP_VERSION`.
 */
export const MIN_DAEMON_VERSION = "1.0.0";

/**
 * Newest daemon release that does not send `X-Daemon-Version` (the header shipped right after it),
 * i.e. what a header-less `POST /ingest` is assumed to be: such requests are refused only once
 * `MIN_DAEMON_VERSION` goes above this. Fixed forever.
 */
export const LAST_HEADERLESS_DAEMON_VERSION = "1.0.72";

// ---------------------------------------------------------------------------------------------
// Installed base and data-driven releases (services/daemon-fleet.service.ts,
// services/release-gate.service.ts, services/error-alerts.service.ts).
// ---------------------------------------------------------------------------------------------

/**
 * How stale a token's `last_used_at` / `last_daemon_seen_at` (and its `daemon_version_sightings`
 * row) may get before a request writes them again (middleware/auth-token.ts). A change of daemon
 * version or channel is always written at once; otherwise a daemon polling every few seconds costs
 * one write per token per this many minutes instead of one per request.
 */
export const DAEMON_SIGHTING_THROTTLE_MINUTES = 10;

/** A token seen within this many days counts as an active install in the adoption view. */
export const ACTIVE_DAEMON_WINDOW_DAYS = 14;

/**
 * Release gate (`GET /_internal/releases/compare`, read by .github/workflows/promote-daemon.yml):
 * a beta is promotable to stable only once it has run for at least `PROMOTION_MIN_EXPOSURE_HOURS`
 * (since the first time any daemon was seen on it) on at least `PROMOTION_MIN_BETA_PLAYERS`
 * distinct players, ...
 */
export const PROMOTION_MIN_EXPOSURE_HOURS = 72;
export const PROMOTION_MIN_BETA_PLAYERS = 3;
/**
 * ... introduces at most this many new error *signatures* (errorType + message with digits
 * normalised, i.e. the fingerprint without its replay hash) that no older release ever reported, ...
 */
export const PROMOTION_MAX_NEW_SIGNATURES = 0;
/**
 * ... and does not report more than `PROMOTION_MAX_OCCURRENCE_RATIO` times the previous stable's
 * error occurrences per active player over the same window. The ratio is only judged once the beta
 * has at least `PROMOTION_MIN_OCCURRENCES_FOR_RATIO` occurrences in that window: below it, a handful
 * of errors on three players is noise, not a regression.
 */
export const PROMOTION_MAX_OCCURRENCE_RATIO = 1.5;
export const PROMOTION_MIN_OCCURRENCES_FOR_RATIO = 20;

/** Error-alert job: a beta still unpromoted (no stable-channel daemon on it) this many days after it was first seen. */
export const STALE_BETA_DAYS = 14;
/**
 * Error-alert job: 426s served over the last 24 h are a "hausse" when there are at least
 * `OUTDATED_SPIKE_MIN_RESPONSES` of them *and* at least `OUTDATED_SPIKE_RATIO` times the 24 h before.
 */
export const OUTDATED_SPIKE_MIN_RESPONSES = 20;
export const OUTDATED_SPIKE_RATIO = 2;
