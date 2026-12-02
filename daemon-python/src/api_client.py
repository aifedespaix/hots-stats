"""Thin HTTP client for POSTing parsed replay payloads to the ingestion API."""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from typing import Sequence

import requests

from . import constants
from .config import Config

logger = logging.getLogger(__name__)

# Every request names this daemon's release, so the API can refuse uploads from one older than its
# `MIN_DAEMON_VERSION` (426, see `DaemonOutdatedError`). Must match `DAEMON_VERSION_HEADER` in
# apps/api/src/lib/daemon-version.ts (apps/api/src/constants.test.ts checks it).
DAEMON_VERSION_HEADER = "X-Daemon-Version"
# ... and its update channel ("stable" / "beta", the settings window's "Canal bêta"), so the API knows
# who runs what (the adoption view and the release gate of /admin/releases). Must match
# `DAEMON_CHANNEL_HEADER` in apps/api/src/lib/daemon-version.ts (checked by constants.test.ts).
DAEMON_CHANNEL_HEADER = "X-Daemon-Channel"


def daemon_channel() -> str:
    """"beta" or "stable" -- re-read from config.json on every call, so ticking "Canal bêta" is
    reported from the next request on, without a restart (like updater.py's `current_channel`)."""
    from .config import is_beta_channel_enabled

    return "beta" if is_beta_channel_enabled() else "stable"


def daemon_headers(access_token: str) -> dict[str, str]:
    """Headers of every daemon request: the token, this release and its update channel."""
    return {
        "Authorization": f"Bearer {access_token}",
        DAEMON_VERSION_HEADER: constants.APP_VERSION,
        DAEMON_CHANNEL_HEADER: daemon_channel(),
    }


class _ChannelHeader(requests.auth.AuthBase):
    """Sets `X-Daemon-Channel` on each request of the session (the channel can change at runtime)."""

    def __call__(self, request: requests.PreparedRequest) -> requests.PreparedRequest:
        request.headers[DAEMON_CHANNEL_HEADER] = daemon_channel()
        return request

_MAX_ATTEMPTS = 4
_BACKOFF_SECONDS = 2.0
_TIMEOUT_SECONDS = 30


class ApiClientError(Exception):
    """Base class for ingestion API errors."""


class AuthError(ApiClientError):
    """The access token was rejected (401): invalid or revoked."""


class ValidationError(ApiClientError):
    """The server rejected the payload (400), e.g. a Zod validation error."""

    def __init__(self, message: str, detail: object) -> None:
        super().__init__(message)
        self.detail = detail


class QuarantinedError(ApiClientError):
    """The server doesn't yet recognize this replay's game build
    (`m_baseBuild`) and has quarantined it server-side for review instead of
    ingesting it (see apps/api/src/routes/ingest.ts, the `resolveAdapter`
    branch, and `raw_replays_quarantine`). Not retried within `post_replay`
    since resending the same build won't change the outcome -- but
    `ingest_file` still records it as a retryable local error, since this is
    expected to start succeeding on its own once someone verifies the build
    server-side (`bun run check-build`) and the next sync attempt picks up
    the same replay again.
    """

    def __init__(self, message: str, base_build: int | None) -> None:
        super().__init__(message)
        self.base_build = base_build


class DaemonOutdatedError(ApiClientError):
    """`POST /ingest` answered 426 (`code: "daemon_outdated"`): this daemon's `APP_VERSION` is below
    the API's `MIN_DAEMON_VERSION`. Says nothing about the replay, and no retry can succeed before
    the daemon updates: the caller keeps the replay queued without spending a retry, holds the
    queue, and forces an update check (see app.py's `_on_daemon_outdated`). Raised on the first
    426, never retried within `post_replay`."""

    def __init__(self, message: str, min_version: str | None) -> None:
        super().__init__(message)
        self.min_version = min_version


class ApiUnavailableError(ApiClientError):
    """The API couldn't be reached or said it's temporarily down: a network error, a gateway /
    availability status (502/503/504, from the reverse proxy in front of a stopped API), a timeout
    or rate limit (408/429), or a 5xx while `GET /health/db` fails too. Says nothing about the
    replay itself: retry it, indefinitely, once the API is back (see upload_scheduler.py)."""


class PayloadRejectedError(ApiClientError):
    """`POST /ingest` keeps answering a 5xx (typically the API's own 500 for an uncaught
    exception) for *this* payload while the API and its database are otherwise healthy (`GET
    /health/db` is 200): a server-side bug on this replay. Retrying it every few minutes won't
    help until the API is fixed, so the scheduler gives it a few tries and then drops it from its
    in-memory queue (it stays `status='error'` in `SyncState`, retried at the next start)."""

    def __init__(self, message: str, status_code: int) -> None:
        super().__init__(message)
        self.status_code = status_code


# Statuses that mean "the API isn't available right now", not "this request is broken".
_UNAVAILABLE_STATUSES = frozenset({408, 429, 502, 503, 504})


@dataclass(frozen=True)
class IngestResult:
    upserted: bool
    match_id: str
    reason: str | None = None


class ApiClient:
    def __init__(self, config: Config) -> None:
        self._base_url = config.api_base_url
        self._session = requests.Session()
        self._session.headers["Authorization"] = f"Bearer {config.access_token}"
        self._session.headers[DAEMON_VERSION_HEADER] = constants.APP_VERSION
        self._session.auth = _ChannelHeader()

    def post_replay(self, payload: dict) -> IngestResult:
        """POSTs a replay payload, retrying on network errors and 5xx responses.

        The daemon's PC can be offline or the API can be briefly unavailable;
        malformed-payload (400) and auth (401) failures are not retried since
        retrying won't change the outcome.

        After the last attempt, raises `ApiUnavailableError` when the API looks down (network
        error, 408/429/502/503/504, or another 5xx while `GET /health/db` fails too) and
        `PayloadRejectedError` when the last answer was a 5xx and the API is otherwise healthy --
        see those classes for what the caller does with each.
        """
        last_error: Exception | None = None
        last_status: int | None = None

        for attempt in range(1, _MAX_ATTEMPTS + 1):
            try:
                response = self._session.post(
                    f"{self._base_url}/ingest", json=payload, timeout=_TIMEOUT_SECONDS
                )
            except requests.RequestException as err:
                last_error = err
                last_status = None
                logger.warning("Ingest request failed (attempt %d/%d): %s", attempt, _MAX_ATTEMPTS, err)
            else:
                if response.status_code == 401:
                    raise AuthError("Access token was rejected (invalid or revoked).")
                if response.status_code == 426:
                    raise _daemon_outdated_error(response)
                if response.status_code == 400:
                    detail = _safe_json(response)
                    raise ValidationError("Server rejected the replay payload.", detail)
                if response.status_code < 500 and response.status_code not in _UNAVAILABLE_STATUSES:
                    response.raise_for_status()
                    body = response.json()
                    if body.get("quarantined"):
                        # 202 with `{quarantined: true, baseBuild}` -- no
                        # `upserted`/`matchId` keys, unlike every other
                        # sub-500 response this endpoint returns. Must be
                        # checked before the `body["upserted"]` access below,
                        # which would otherwise raise a bare KeyError here.
                        base_build = body.get("baseBuild")
                        raise QuarantinedError(
                            "Server does not yet recognize this replay's game build "
                            f"({base_build}); it has been quarantined server-side for "
                            "review and will sync automatically once the build is verified.",
                            base_build,
                        )
                    return IngestResult(
                        upserted=body["upserted"],
                        match_id=body["matchId"],
                        reason=body.get("reason"),
                    )
                last_status = response.status_code
                last_error = ApiClientError(f"Server error {response.status_code}: {_safe_json(response)}")
                logger.warning("Ingest request failed (attempt %d/%d): %s", attempt, _MAX_ATTEMPTS, last_error)

            if attempt < _MAX_ATTEMPTS:
                time.sleep(_BACKOFF_SECONDS * (2 ** (attempt - 1)))

        assert last_error is not None
        if (
            last_status is not None
            and last_status >= 500
            and last_status not in _UNAVAILABLE_STATUSES
            and self._database_reachable()
        ):
            raise PayloadRejectedError(
                f"Server error {last_status} on this replay after {_MAX_ATTEMPTS} attempts "
                "while the API is otherwise healthy",
                last_status,
            ) from last_error
        raise ApiUnavailableError(
            f"Failed to reach the ingestion API after {_MAX_ATTEMPTS} attempts"
        ) from last_error

    def _database_reachable(self) -> bool:
        """`GET /health/db` answers 200: the API process *and* its database work, so a 5xx from
        `/ingest` is about the request, not an outage. Never raises; one try, short timeout."""
        try:
            response = self._session.get(f"{self._base_url}/health/db", timeout=5)
        except requests.RequestException:
            return False
        return response.status_code == 200

    def post_draft_snapshot(self, payload: dict, timeout: float = 10.0) -> bool:
        """POSTs a live-draft snapshot. Unlike `post_replay`, this is
        time-sensitive -- the draft is happening right now -- so it's a
        single best-effort attempt rather than a retrying one: by the time a
        multi-attempt backoff would succeed, the draft the player wanted to
        see stats for is probably long over. Returns whether it succeeded;
        never raises, since a failed capture must never crash the daemon's
        hotkey callback (see draft_capture.py)."""
        try:
            response = self._session.post(f"{self._base_url}/draft/snapshot", json=payload, timeout=timeout)
        except requests.RequestException as err:
            logger.warning("Failed to submit draft snapshot: %s", err)
            return False

        if response.status_code >= 400:
            logger.warning("Draft snapshot rejected (%d): %s", response.status_code, _safe_json(response))
            return False
        return True

    def post_samples(self, map_id: str, points: list[dict], timeout: float = 10.0) -> bool:
        """POSTs a map's raw calibration sample points to `/spatial/samples`.
        Single best-effort attempt, same as `post_draft_snapshot`/
        `post_ingest_error`: this is a diagnostic side-channel, not the real
        replay upload -- a failure here must never turn a successful parse
        into a reported ingestion failure (see ingestion.py's `ingest_file`,
        the only caller). Logged at `debug`/`warning`, deliberately never
        `error`, so it never reads like a real ingestion problem in the
        Debug window."""
        try:
            response = self._session.post(
                f"{self._base_url}/spatial/samples",
                json={"mapId": map_id, "points": points},
                timeout=timeout,
            )
        except requests.RequestException as err:
            logger.debug("Failed to submit calibration sample for %r: %s", map_id, err)
            return False

        if response.status_code >= 400:
            logger.warning(
                "Calibration sample for %r rejected (%d): %s", map_id, response.status_code, _safe_json(response)
            )
            return False
        return True

    def post_ingest_error(self, report: dict, timeout: float = 10.0) -> bool:
        """POSTs one local ingestion failure to `/ingest/errors`, so it's
        triageable centrally instead of only visible in this one player's own
        Debug window -- see ingestion.py's `_report_error`, the only caller.
        Single best-effort attempt, same as `post_draft_snapshot`: never
        raises and isn't retried, since a failed *error report* must not
        itself become a second failure for the sync loop to handle, and the
        underlying failure is already recorded locally (sync_state.py's
        `mark_error`) regardless of whether this call succeeds.

        Returns True when the report was delivered *or is undeliverable*: any
        4xx other than 401/408/429 is a permanent rejection (an older API not
        knowing this `errorType`, text over the server's length limit), and
        retrying it would block the offline queue's head forever, so the caller
        should drop it. False (retry later) for 401/408/429, 5xx and network
        errors."""
        try:
            response = self._session.post(f"{self._base_url}/ingest/errors", json=report, timeout=timeout)
        except requests.RequestException as err:
            logger.debug("Failed to report ingestion error to the API: %s", err)
            return False

        if response.status_code >= 400:
            logger.debug("Ingestion error report rejected (%d): %s", response.status_code, _safe_json(response))
            return 400 <= response.status_code < 500 and response.status_code not in (401, 408, 429)
        return True

    def lookup_matches(
        self, *, replay_hashes: Sequence[str] = (), match_ids: Sequence[str] = (), timeout: float = 15.0
    ) -> list[dict] | None:
        """`POST /ingest/matches/lookup`: display data (map, hero, mode, date, result) the server
        already holds for replays this daemon tracks, so the Sync tab can fill its table without
        reparsing. Best-effort like `post_ingest_error`: returns None when the API can't answer,
        and the caller simply tries again on its next pass."""
        try:
            response = self._session.post(
                f"{self._base_url}/ingest/matches/lookup",
                json={"replayHashes": list(replay_hashes), "matchIds": list(match_ids)},
                timeout=timeout,
            )
        except requests.RequestException as err:
            logger.debug("Match lookup failed: %s", err)
            return None
        if response.status_code >= 400:
            logger.debug("Match lookup rejected (%d): %s", response.status_code, _safe_json(response))
            return None
        try:
            return list(response.json()["matches"])
        except (ValueError, KeyError, TypeError):
            logger.debug("Match lookup returned an unexpected body")
            return None


def _daemon_outdated_error(response: requests.Response) -> DaemonOutdatedError:
    body = _safe_json(response)
    body = body if isinstance(body, dict) else {}
    min_version = body.get("minDaemonVersion")
    message = body.get("error")
    return DaemonOutdatedError(
        message
        if isinstance(message, str) and message
        else f"This daemon (v{constants.APP_VERSION}) is older than the API accepts; update it.",
        min_version if isinstance(min_version, str) and min_version else None,
    )


def _safe_json(response: requests.Response) -> object:
    try:
        return response.json()
    except ValueError:
        return response.text


# --- Lightweight, non-retrying helpers for the settings window -------------
#
# These back the live green/red status indicators in gui.py. Unlike
# `ApiClient.post_replay` (used for real ingestion), they fail fast and
# silently: a flaky connection while the user is mid-typing should just show
# a red dot, not retry with backoff and block the UI.


def ping_health(base_url: str, timeout: float = 3.0) -> bool:
    """True iff `GET {base_url}/health` responds 200. Used to validate the
    API Base URL field without needing a token."""
    try:
        response = requests.get(f"{base_url.rstrip('/')}/health", timeout=timeout)
    except requests.RequestException:
        return False
    return response.status_code == 200


def fetch_version(base_url: str, access_token: str, timeout: float = 5.0) -> dict | None:
    """Best-effort `GET {base_url}/ingest/version` fetch: `{"apiVersion":
    ..., "minParserVersion": ...}`. Used both at daemon startup (to decide
    whether previously-synced replays need reprocessing -- see app.py's
    `_sync_api_version` and `sync_state.invalidate_stale`) and in the
    settings window (to display the API's version). Returns None on any
    failure; callers must treat that as "unknown", not "API wants nothing
    resynced" -- see `_sync_api_version`, which leaves existing sync state
    untouched in that case."""
    try:
        response = requests.get(
            f"{base_url.rstrip('/')}/ingest/version",
            headers=daemon_headers(access_token),
            timeout=timeout,
        )
    except requests.RequestException:
        return None
    if response.status_code != 200:
        return None
    try:
        return response.json()
    except ValueError:
        return None


def fetch_calibrations(base_url: str, access_token: str, timeout: float = 5.0) -> dict[str, dict] | None:
    """Best-effort `GET {base_url}/spatial/calibrations/by-layer` fetch:
    `{mapId: {layerKey: {minX, maxX, minY, maxY, updatedAt}}}` for every
    calibrated map, one inner entry per calibrated layer (`""` = a map's
    default/only level). Deliberately hits the `/by-layer` path, not the
    legacy `/spatial/calibrations` (which serves the older flat, default-
    layer-only shape forever, for daemon builds before this one) -- see
    apps/api/src/routes/spatial.ts. `updatedAt` is used (not by
    `parser.build_payload`'s normalization math, which only reads the 4
    bound keys per layer) to detect a layer that's new or was just
    recalibrated since the last run -- see
    `ingestion.sync_spatial_calibrations`, which diffs against the
    previous run's cached dict and invalidates that map's already-synced
    replays so they get reparsed. Cached in `SyncState`'s `meta` table so
    a temporarily-unreachable API falls back to the last known
    calibrations instead of treating every map as uncalibrated. Returns
    None on any failure -- callers must treat that as "unknown", not
    "nothing is calibrated"."""
    try:
        response = requests.get(
            f"{base_url.rstrip('/')}/spatial/calibrations/by-layer",
            headers=daemon_headers(access_token),
            timeout=timeout,
        )
    except requests.RequestException:
        return None
    if response.status_code != 200:
        return None
    try:
        return response.json()
    except ValueError:
        return None


def fetch_summary(base_url: str, access_token: str, timeout: float = 5.0) -> dict | None:
    """Best-effort `GET {base_url}/ingest/summary` fetch, used to validate the
    Access Token field and to show the "games recorded" stat. Returns None on
    any failure (network error, timeout, invalid/expired token) — the caller
    only uses this for UI feedback, never for the daemon's actual config."""
    try:
        response = requests.get(
            f"{base_url.rstrip('/')}/ingest/summary",
            headers=daemon_headers(access_token),
            timeout=timeout,
        )
    except requests.RequestException:
        return None
    if response.status_code != 200:
        return None
    try:
        return response.json()
    except ValueError:
        return None

def fetch_web_origin(base_url: str, timeout: float = 3.0) -> str | None:
    """Reads the dashboard origin the API advertises on its public health
    endpoint. Used by the browser handshake, before the daemon holds any
    token (GET /ingest/version requires one, /health does not). Best-effort:
    returns None on any failure, so callers fall back to guessing."""
    try:
        response = requests.get(f"{base_url.rstrip('/')}/health", timeout=timeout)
    except requests.RequestException:
        return None
    if response.status_code != 200:
        return None
    try:
        body = response.json()
    except ValueError:
        return None
    origin = body.get("webOrigin") if isinstance(body, dict) else None
    return origin if isinstance(origin, str) and origin else None


def post_daemon_token(
    base_url: str, code: str, code_verifier: str, timeout: float = 15.0
) -> str | None:
    """Exchanges a one-time authorization code (plus its PKCE verifier) for a
    personal access token. Returns the raw token, or None on any failure --
    the caller turns that into a user-facing message, this never raises."""
    try:
        response = requests.post(
            f"{base_url.rstrip('/')}/auth/daemon/token",
            json={"code": code, "codeVerifier": code_verifier},
            timeout=timeout,
        )
    except requests.RequestException as err:
        logger.warning("Daemon token exchange failed: %s", err)
        return None

    if response.status_code != 201:
        logger.warning(
            "Daemon token exchange rejected (%d): %s", response.status_code, _safe_json(response)
        )
        return None

    try:
        token = response.json().get("token")
    except ValueError:
        return None
    return token if isinstance(token, str) and token else None
