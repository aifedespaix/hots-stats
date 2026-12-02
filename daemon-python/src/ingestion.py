"""Turns a replay file on disk into an upload, shared by the CLI (`main.py`)
and the tray app's background daemon thread (`app.py`).

Split out of `main.py` so both can import it without `main` <-> `app`
becoming a circular import.
"""

from __future__ import annotations

import json
import logging
import threading
import traceback
from collections import OrderedDict
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Sequence

from . import api_client, constants
from .accounts_discovery import WatchDir
from . import parser as replay_parser
from .config import Config
from .error_reporter import ErrorReporter
from .hasher import hash_replay_file
from .sync_state import SyncState

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class IngestOutcome:
    """Result of one `ingest_file` call, for callers that want to react to
    it: the tray daemon's live stats (see status.py, app.py), and
    `--resync`'s summary below."""

    status: str  # "uploaded" | "skipped" | "error"
    detail: str | None = None
    # Set only when `status == "skipped"` for a reason worth breaking out in
    # the UI as its own category (currently: "ai_player") -- as opposed to
    # the plain "already synced" / server no-op skips, which stay `None`
    # here since there's nothing notable to report about them.
    skip_reason: str | None = None
    # Set on `status == "error"` for the kinds the scheduler reacts to: "auth" (every later
    # request will fail the same way -- stop), "server" (API unreachable/down after
    # `post_replay`'s own retries -- back off, keep it queued for as long as it takes) and
    # "rejected" (a 5xx on this payload while the API is healthy -- give up on it after a few
    # tries, see upload_scheduler.py) and "outdated" (the API refuses this daemon's release: hold
    # every upload until the update, without counting it as an attempt). None for everything else (a bad replay says nothing about
    # the API).
    error_kind: str | None = None
    # With `error_kind="outdated"` (the API refused this daemon's release, 426): the
    # `minDaemonVersion` it requires, when it said.
    min_daemon_version: str | None = None


class PayloadCache:
    """Parsed payloads of replays whose upload failed for a reason worth retrying (API down, 5xx),
    so the scheduler's next attempt -- 5 minutes later, or 100 attempts later during a long outage
    -- re-POSTs them instead of re-parsing the whole replay each time (seconds of CPU per file,
    on a player's gaming PC).

    Keyed by path + size + mtime: a replay file whose bytes changed is parsed again. An entry is
    only reused with the same `calibrations` object it was parsed with (the daemon resolves them
    once per start, just after the scheduler starts, so the first attempts can run without them).
    Bounded LRU (`max_entries`; a payload is ~100 KB of JSON, so a few hundred KB to ~1 MB in
    memory), since a long outage can queue every replay on disk; anything
    evicted is simply parsed again. Thread-safe (the tray's `--resync` and the scheduler never
    share one, but it costs nothing)."""

    def __init__(self, max_entries: int = 16) -> None:
        self._max = max_entries
        self._entries: OrderedDict[tuple[str, int, int], tuple[object, dict]] = OrderedDict()
        self._lock = threading.Lock()

    @staticmethod
    def _key(path: Path) -> tuple[str, int, int] | None:
        try:
            stat = path.stat()
        except OSError:
            return None
        return (str(path), stat.st_size, stat.st_mtime_ns)

    def get(self, path: Path, calibrations: object) -> dict | None:
        key = self._key(path)
        with self._lock:
            entry = self._entries.get(key) if key is not None else None
            if entry is None or entry[0] is not calibrations:
                return None
            self._entries.move_to_end(key)
            return dict(entry[1])

    def put(self, path: Path, calibrations: object, payload: dict) -> None:
        key = self._key(path)
        if key is None:
            return
        with self._lock:
            self._entries.pop(key, None)  # a stale entry for an older mtime goes too, below
            for stale in [k for k in self._entries if k[0] == key[0]]:
                del self._entries[stale]
            self._entries[key] = (calibrations, dict(payload))
            while len(self._entries) > self._max:
                self._entries.popitem(last=False)

    def discard(self, path: Path) -> None:
        with self._lock:
            for key in [k for k in self._entries if k[0] == str(path)]:
                del self._entries[key]

    def __len__(self) -> int:
        with self._lock:
            return len(self._entries)


def _report_error(
    client: api_client.ApiClient,
    sync_state: SyncState | None,
    *,
    error_type: Literal["parse", "auth", "validation", "server", "quarantine"],
    replay_hash: str | None,
    base_build: int | None,
    message: str,
    reporter: ErrorReporter | None = None,
) -> None:
    """Best-effort forwards one local ingestion failure to the API (`POST
    /ingest/errors`, see `daemonErrorReportInputSchema`) so it's triageable
    centrally instead of only visible in this one player's local Debug
    window. Gated on `sync_state` being present, same as the `mark_error`
    call right before each of this function's 4 call sites below: both only
    run in the real background daemon / `--resync` CLI (see app.py /
    main.py), never in a bare `ingest_file(client, path)` call.

    Must be called while still inside the `except` block that caught the
    failure -- `traceback.format_exc()` reads the currently handled
    exception, which is only available within that block's dynamic extent.
    """
    if sync_state is None:
        return
    if reporter is not None:
        reporter.report(
            error_type,
            message,
            replay_hash=replay_hash,
            base_build=base_build,
            error_log=traceback.format_exc(),
        )
        return
    client.post_ingest_error(
        {
            "replayHash": replay_hash,
            "baseBuild": base_build,
            "errorType": error_type,
            "errorMessage": message[:2000],
            "errorLog": traceback.format_exc()[:8000],
            "parserVersion": constants.PARSER_VERSION,
            "daemonVersion": constants.APP_VERSION,
        }
    )


def display_fields(payload: dict) -> dict:
    """The few payload fields the Sync tab shows, so a freshly uploaded replay's row is complete
    without asking the API. Hero/result are the *account owner's* (`selfBattletag`), absent when
    the replay's folder account didn't play in it."""
    self_tag = payload.get("selfBattletag")
    me = next((p for p in payload.get("players", []) if self_tag and p.get("battletag") == self_tag), None)
    return {
        "base_build": payload.get("m_baseBuild"),
        "game_mode": payload.get("gameMode"),
        "played_at": payload.get("playedAt"),
        "hero": me.get("heroId") if me else None,
        "won": me.get("winner") if me else None,
    }


def ingest_file(
    client: api_client.ApiClient,
    path: Path,
    sync_state: SyncState | None = None,
    api_version: str | None = None,
    calibrations: dict[str, dict] | None = None,
    toon_handle: str | None = None,
    reporter: ErrorReporter | None = None,
    payload_cache: PayloadCache | None = None,
) -> IngestOutcome:
    """Parses and uploads one replay.

    When `sync_state` is given, a replay already recorded as synced at the
    current (or a newer) `constants.PARSER_VERSION` is skipped without
    re-parsing or re-uploading it, and any replay successfully confirmed by
    the server (newly uploaded, or already up to date there) is recorded so
    future calls skip it too, tagged with `api_version` (the version
    `GET /ingest/version` reported at daemon startup, see `app.py`) for the
    Debug report. Figuring out "already synced" needs the file's content
    hash, which normally means reading it in full (`hasher.hash_replay_file`)
    -- but if this exact path, size and mtime were already hashed on a
    previous call, `sync_state.cached_hash` returns that hash straight away
    instead, so an unchanged replay isn't read from disk again on every
    daemon startup just to learn nothing changed (see
    tasks/daemon-audit-2026-08-12.md, 2.4). A replay that errors (e.g. an
    unparseable file, or a server rejection) is recorded with its error and
    full traceback instead -- shown in the Debug window (gui.py) -- and
    retried on the next call, since fixing the underlying issue (a code
    update, a reachable API) is exactly what should make it sync next time.
    The one exception is a parse error (`replay_parser.ReplayParseError`):
    once it's failed `constants.MAX_PARSE_RETRY_ATTEMPTS` times at the same
    `PARSER_VERSION`, it's a corrupt/incomplete file that will never parse
    at this build, so it's skipped without reparsing or re-reporting until a
    future PARSER_VERSION bump gives it a fresh budget (see sync_state.py's
    `mark_parse_error` / `parse_retry_budget_exhausted`).
    A replay that's intentionally excluded rather than broken (currently:
    it includes an AI player -- `replay_parser.ReplaySkipped`) is recorded
    separately via `sync_state.mark_skipped`, gated by `parser_version` the
    same way a synced replay is (so it's not re-parsed every startup either)
    but kept out of the Debug report's error count.

    `calibrations` (the Daemon's cached `GET /spatial/calibrations`
    dictionary, see app.py's `_sync_spatial_calibrations`) is passed through
    to `replay_parser.parse_replay`. When the parsed replay's map has no
    calibration, its raw positions come back under the payload's internal
    `_pendingSpatialSample` key instead of a `spatial` block -- popped here
    and best-effort POSTed to `/spatial/samples` (never raises, never
    affects this call's outcome either way) before the real replay upload.

    Never raises: every failure this function knows how to name (a bad
    replay file, a rejected/unreachable API call) gets a specific handler
    below, and anything it doesn't recognize -- a malformed API response, a
    local sqlite hiccup -- still falls through to a final catch-all rather
    than escaping. One bad replay must never take the whole sync loop down
    with it (`app.py`'s `_run_sync_loop` calls this from a small pool of
    worker threads, with no try/except of its own around each call): before
    this guarantee existed, an unanticipated exception here would silently
    kill the background "hots-replay-watcher" thread mid-run, leaving the
    settings window frozen on "en cours de synchronisation : <this file>"
    forever with the remaining replays never attempted and no error shown
    anywhere.

    `payload_cache` (the scheduler's retries, see app.py): a replay whose upload failed with an
    API error ("server"/"rejected") keeps its parsed payload there, and the next attempt
    re-POSTs it instead of parsing the file again. A successful upload drops the entry; other
    failures leave it to the cache's LRU eviction.
    """
    replay_hash: str | None = None
    if sync_state is not None:
        try:
            stat = path.stat()
        except OSError as err:
            logger.warning("Could not stat %s, hashing it in full: %s", path, err)
            stat = None

        cached = sync_state.cached_hash(str(path), stat.st_size, stat.st_mtime) if stat is not None else None
        if cached is not None:
            # Same path, size and mtime as the last time this daemon hashed
            # it -- the content hasn't changed, so skip reading the file's
            # bytes again just to recompute a hash we already know. This is
            # what keeps a startup with thousands of already-synced replays
            # from re-reading every single one of them in full every time.
            replay_hash = cached
        else:
            try:
                replay_hash = hash_replay_file(path)
            except OSError as err:
                logger.warning("Could not hash %s, parsing it in full: %s", path, err)
            else:
                if stat is not None:
                    sync_state.cache_hash(str(path), stat.st_size, stat.st_mtime, replay_hash)

        if replay_hash is not None and sync_state.is_up_to_date(replay_hash, constants.PARSER_VERSION):
            logger.debug("Skipping %s: already synced", path)
            return IngestOutcome("skipped", "already synced")

        if replay_hash is not None and sync_state.parse_retry_budget_exhausted(
            replay_hash, constants.parse_attempt_key(), constants.MAX_PARSE_RETRY_ATTEMPTS
        ):
            # Already failed to parse `constants.MAX_PARSE_RETRY_ATTEMPTS`
            # times at this exact PARSER_VERSION -- a parse error is a pure
            # function of the file's bytes and this build's parsing code, so
            # retrying it again would just reproduce the same failure. Skips
            # both the CPU cost of reparsing and another identical
            # `/ingest/errors` report; a future PARSER_VERSION or heroprotocol
            # bump resets the budget (see `constants.parse_attempt_key`).
            logger.debug("Skipping %s: parse retry budget exhausted for this parser version", path)
            return IngestOutcome("skipped", "parse retry budget exhausted")

    payload: dict | None = None
    try:
        cached_payload = payload_cache.get(path, calibrations) if payload_cache is not None else None
        if cached_payload is not None:
            # A previous attempt parsed this exact file and its calibration sample (if any) was
            # already sent then: just re-POST.
            logger.debug("Retrying %s with its cached parsed payload", path)
            payload = cached_payload
            pending_sample = None
        else:
            payload = replay_parser.parse_replay(
                path, calibrations=calibrations, expected_toon_handle=toon_handle
            )
            pending_sample = payload.pop("_pendingSpatialSample", None)
        if pending_sample is not None:
            client.post_samples(pending_sample["mapId"], pending_sample["points"])
            logger.info(
                "Map %r sent for calibration (%d sample point(s)).",
                pending_sample["mapId"],
                len(pending_sample["points"]),
            )
        result = client.post_replay(payload)
    except replay_parser.ReplaySkipped as err:
        # Not a failure -- the replay was read fine, it's just intentionally
        # excluded (e.g. it has an AI player). Must be matched before the
        # `ReplayParseError` branch below since it's a subclass of it. Never
        # forwarded via `_report_error`: there's nothing to triage centrally
        # about a deliberate skip, and `mark_skipped` (unlike `mark_error`)
        # keeps it out of the Debug report's error count while still
        # gating it by `parser_version` so it isn't re-parsed every startup.
        logger.info("Skipping %s: %s", path, err)
        if sync_state is not None and replay_hash is not None:
            sync_state.mark_skipped(replay_hash, str(path), err.reason, str(err), constants.PARSER_VERSION)
        return IngestOutcome("skipped", str(err), skip_reason=err.reason)
    except replay_parser.ReplayParseError as err:
        logger.warning("Skipping %s: %s", path, err)
        if sync_state is not None and replay_hash is not None:
            sync_state.mark_parse_error(
                replay_hash, str(path), str(err), traceback.format_exc(), constants.parse_attempt_key()
            )
        _report_error(
            client,
            sync_state,
            error_type="parse",
            replay_hash=replay_hash,
            # Set by `ReplayIncoherentDecodeError`: lets the API's error view group a build the
            # protocol fallback cannot read. Unknown for other parse failures.
            base_build=getattr(err, "base_build", None),
            message=str(err),
            reporter=reporter,
        )
        return IngestOutcome("error", str(err))
    except api_client.AuthError as err:
        # Every subsequent request will fail the same way, but the watcher
        # callback runs on a background thread, so we can only log loudly
        # here and keep going rather than cleanly stop the daemon.
        logger.error("%s", err)
        if sync_state is not None:
            sync_state.mark_error(payload["replayHash"], str(path), str(err), traceback.format_exc())
        _report_error(
            client,
            sync_state,
            error_type="auth",
            replay_hash=payload["replayHash"],
            base_build=payload.get("m_baseBuild"),
            message=str(err),
            reporter=reporter,
        )
        return IngestOutcome("error", str(err), error_kind="auth")
    except api_client.DaemonOutdatedError as err:
        # The API refuses this daemon's release (426, below its MIN_DAEMON_VERSION): nothing is
        # wrong with the replay, so it is neither marked as an error locally nor reported, and it
        # spends no retry -- the payload is kept so the upload after the update doesn't reparse,
        # and the scheduler holds the queue until the update lands (upload_scheduler.py, "outdated").
        logger.warning("Upload of %s refused, daemon update required: %s", path, err)
        if payload_cache is not None:
            payload_cache.put(path, calibrations, payload)
        return IngestOutcome("error", str(err), error_kind="outdated", min_daemon_version=err.min_version)
    except api_client.QuarantinedError as err:
        # The server also keeps the raw payload (raw_replays_quarantine); the report
        # here is the index entry that puts unhandled builds in the same triage view as
        # every other failure. Still recorded locally via `mark_error` so it's retried
        # automatically once the build is verified server-side.
        logger.warning("%s: %s", path, err)
        if sync_state is not None:
            sync_state.mark_error(
                payload["replayHash"], str(path), str(err), traceback.format_exc(),
                error_kind="quarantine", base_build=err.base_build,
            )
        _report_error(
            client,
            sync_state,
            error_type="quarantine",
            replay_hash=payload["replayHash"],
            base_build=err.base_build,
            message=str(err),
            reporter=reporter,
        )
        return IngestOutcome("error", str(err))
    except api_client.ValidationError as err:
        logger.error("Server rejected %s: %s (detail: %s)", path, err, err.detail)
        message = f"{err} ({err.detail})"
        if sync_state is not None:
            sync_state.mark_error(payload["replayHash"], str(path), message, traceback.format_exc())
        _report_error(
            client,
            sync_state,
            error_type="validation",
            replay_hash=payload["replayHash"],
            base_build=payload.get("m_baseBuild"),
            message=message,
            reporter=reporter,
        )
        return IngestOutcome("error", message)
    except api_client.ApiClientError as err:
        # API unreachable/down (`ApiUnavailableError`), or a 5xx on this payload while the API is
        # healthy (`PayloadRejectedError`). Either way the parsed payload is still good: keep it
        # for the scheduler's next attempt. A long outage repeats this branch every few minutes
        # for every queued replay; `mark_error` just refreshes the same row and the reporter
        # collapses identical reports by fingerprint (also in its offline queue), so neither grows.
        logger.error("Failed to ingest %s: %s", path, err)
        if payload_cache is not None:
            payload_cache.put(path, calibrations, payload)
        if sync_state is not None:
            sync_state.mark_error(payload["replayHash"], str(path), str(err), traceback.format_exc())
        _report_error(
            client,
            sync_state,
            error_type="server",
            replay_hash=payload["replayHash"],
            base_build=payload.get("m_baseBuild"),
            message=str(err),
            reporter=reporter,
        )
        kind = "rejected" if isinstance(err, api_client.PayloadRejectedError) else "server"
        return IngestOutcome("error", str(err), error_kind=kind)
    except Exception as err:  # noqa: BLE001 -- deliberate catch-all, see docstring
        # Not something any handler above recognizes -- e.g. the server (or
        # a proxy/WAF in front of it) returning a 2xx response with a
        # non-JSON or unexpected-shape body, which raises deep inside
        # `requests`/`client.post_replay` rather than as one of the named
        # api_client exceptions. `payload` is bound here in every realistic
        # case (parse_replay only ever raises ReplayParseError, handled
        # above), but fall back to the pre-parse hash rather than risk a
        # second, masking exception if it somehow isn't.
        logger.exception("Unexpected error ingesting %s", path)
        message = f"{type(err).__name__}: {err}"
        error_hash = (payload or {}).get("replayHash") or replay_hash
        if sync_state is not None and error_hash is not None:
            sync_state.mark_error(error_hash, str(path), message, traceback.format_exc())
        _report_error(
            client,
            sync_state,
            error_type="server",
            replay_hash=error_hash,
            base_build=(payload or {}).get("m_baseBuild"),
            message=message,
            reporter=reporter,
        )
        return IngestOutcome("error", message)

    if payload_cache is not None:
        payload_cache.discard(path)
    if sync_state is not None:
        try:
            sync_state.mark_synced(
                payload["replayHash"],
                payload["parserVersion"],
                file_path=str(path),
                api_version=api_version,
                match_id=result.match_id,
                map_slug=payload.get("map"),
                **display_fields(payload),
            )
        except Exception:
            # The upload itself already succeeded server-side (`result` is
            # back) -- losing the local "already synced" record only means
            # this one replay gets reparsed and re-POSTed next run, which the
            # server upserts as a no-op. A successful upload must never be
            # reported as an ingestion failure over a local bookkeeping
            # write, so this is deliberately not routed through mark_error /
            # _report_error like the branches above.
            logger.warning("Uploaded %s but failed to record it locally", path, exc_info=True)

    if result.upserted:
        logger.info("Ingested %s -> match %s", path, result.match_id)
        return IngestOutcome("uploaded")
    logger.info("Skipped %s (%s)", path, result.reason)
    return IngestOutcome("skipped", result.reason)


def resync(
    client: api_client.ApiClient,
    watch_dirs: Sequence[WatchDir],
    sync_state: SyncState | None = None,
    calibrations: dict[str, dict] | None = None,
    reporter: ErrorReporter | None = None,
) -> None:
    """Parses and (re-)uploads every replay in every watched folder.

    Safe to run repeatedly: the API upserts by `replayHash`, so re-posting
    an already-ingested replay is a no-op rather than a duplicate. Passing
    `sync_state` also skips replays already known to be up to date, instead
    of reparsing and reposting all of them every time. `calibrations` is
    passed through to `ingest_file` -- see its docstring. Each folder's toon
    handle (see accounts_discovery.watch_dirs) is forwarded so replays are
    attributed to the account that wrote them.
    """
    replay_files: list[tuple[Path, str | None]] = []
    for watch_dir in watch_dirs:
        replay_files.extend(
            (path, watch_dir.toon_handle) for path in sorted(watch_dir.path.glob("*.StormReplay"))
        )
    logger.info("Resyncing %d replay(s) from %d folder(s)", len(replay_files), len(watch_dirs))
    uploaded = skipped = failed = 0
    for path, toon_handle in replay_files:
        outcome = ingest_file(
            client,
            path,
            sync_state,
            calibrations=calibrations,
            toon_handle=toon_handle,
            reporter=reporter,
        )
        if outcome.status == "uploaded":
            uploaded += 1
        elif outcome.status == "skipped":
            skipped += 1
        else:
            failed += 1
    # A headless resync has no scheduler, so this is its only flush. flush() delivers at
    # most one report per rate-limit interval, so the rest are persisted to the offline
    # queue, where the tray daemon's reporter delivers them on its next run.
    if reporter is not None:
        reporter.flush()
        reporter.persist_pending()
    logger.info(
        "Resync complete: %d uploaded, %d already up to date, %d failed", uploaded, skipped, failed
    )


_SPATIAL_CALIBRATIONS_META_KEY = "spatial_calibrations"


def _previously_cached_calibrations(sync_state: SyncState) -> dict[str, dict[str, dict]]:
    cached = sync_state.get_meta(_SPATIAL_CALIBRATIONS_META_KEY)
    if not cached:
        return {}
    try:
        return json.loads(cached)
    except (TypeError, ValueError):
        # Guards against a corrupted/unexpected local cache value (e.g. a
        # pre-upgrade meta row, or a mocked SyncState in tests) -- worst
        # case is the same as no cache at all: every map is treated as
        # uncalibrated / never-before-seen for this run.
        return {}


def sync_spatial_calibrations(config: Config, sync_state: SyncState) -> dict[str, dict[str, dict]]:
    """Called once per parse batch -- the tray daemon's startup/periodic
    resync (app.py's `_run_sync_loop`) and a headless `--resync` (main.py)
    alike, same as `resync()`/`ingest_file()` above are shared by both: it
    fetches the current map-bounds calibration dictionary (`GET
    /spatial/calibrations`) and caches it in `SyncState`'s `meta` table so
    `parser.build_payload` can normalize a known map's positions into a
    `spatial` block (see that function's docstring and
    tasks/epic-10-analyse-spatiale.md).

    Also the *only* place that makes calibrating a map retroactive: a map
    whose `updatedAt` is new or newer than what was cached last run has had
    its replays' "already synced" record dropped via
    `SyncState.invalidate_stale_for_maps`, so they get reparsed (now with a
    `spatial` block) and re-uploaded on this run instead of being skipped
    forever -- without this diff, a map calibrated *after* its matches were
    already ingested would never unlock heatmaps for them, since
    `is_up_to_date` only ever compares parser versions, never calibration
    state.

    Best-effort like `app.py`'s `_sync_api_version`: if the API can't be
    reached, falls back to the last successfully-cached dictionary rather
    than treating every map as uncalibrated -- an offline blip must not make
    every replay parsed during it needlessly re-POST a calibration sample
    for maps that are, in fact, already calibrated. No invalidation happens
    in that case either, for the same reason: nothing has actually changed.
    """
    calibrations = api_client.fetch_calibrations(config.api_base_url, config.access_token)
    if calibrations is None:
        logger.info("Could not reach the API to fetch spatial calibrations; using last known values.")
        return _previously_cached_calibrations(sync_state)

    previous = _previously_cached_calibrations(sync_state)
    changed_maps = {
        map_slug
        for map_slug, layers in calibrations.items()
        for layer_key, bounds in layers.items()
        if map_slug not in previous
        or layer_key not in previous[map_slug]
        or previous[map_slug][layer_key].get("updatedAt") != bounds.get("updatedAt")
    }
    if changed_maps:
        invalidated = sync_state.invalidate_stale_for_maps(changed_maps)
        if invalidated:
            logger.info(
                "%d map(s) newly or re-calibrated (%s): %d previously-synced replay(s) will be resynced.",
                len(changed_maps),
                ", ".join(sorted(changed_maps)),
                invalidated,
            )

    sync_state.set_meta(_SPATIAL_CALIBRATIONS_META_KEY, json.dumps(calibrations))
    return calibrations
