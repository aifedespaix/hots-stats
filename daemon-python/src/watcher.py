"""Watches the replays folder for newly-written `.StormReplay` files.

Two sources report candidate files: the `watchdog` observer (event-driven) and a periodic
re-scan of every folder (a fallback for dropped OS notifications, see
`_POLL_INTERVAL_SECONDS`). Neither hands a file to the caller directly: both only *offer* it to
a `_ReplayTracker`, and `watch_replays`' own loop -- never the observer thread, which must stay
free to keep draining OS events -- checks each candidate without blocking:

1. its size must be non-zero and unchanged between two checks (the game can still be writing
   the file when `on_created` fires);
2. it must then open for reading -- on Windows, Heroes of the Storm can still hold the handle
   for a moment after the last write, and parsing would fail with a `PermissionError`.

A candidate that isn't ready yet (still growing, locked, any `OSError`) is re-checked later
with a capped backoff instead of being dropped; only a file that disappeared is forgotten (if it
comes back, the next event or re-scan offers it again). A path is marked *seen* -- never
offered again for this run -- only once the caller's `on_replay_ready` returned for it.
"""

from __future__ import annotations

import logging
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Container, Iterable, Sequence

from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer

logger = logging.getLogger(__name__)

# Delay between two size checks of a candidate file (stable = same size twice in a row).
_STABILITY_POLL_SECONDS = 1.0
# After this many checks without the file becoming ready (still growing, or still locked),
# keep checking -- but at `_RETRY_MAX_SECONDS` instead of every poll, and say so once in the log.
_STABILITY_MAX_POLLS = 30
# Upper bound of the backoff between checks of a file that errors (locked, `OSError`).
_RETRY_MAX_SECONDS = 30.0
# How often `watch_replays`' loop wakes up to check due candidates and the stop event.
_TICK_SECONDS = 0.5

# Belt-and-suspenders re-scan of the folder, on top of the `watchdog` event
# above: a filesystem-change notification can be dropped by the OS (seen in
# practice on Windows -- a `ReadDirectoryChangesW` buffer overflow, or an
# antivirus/cloud-sync tool briefly locking the folder), which would
# otherwise leave a replay sitting unsynced until the daemon's next restart.
_POLL_INTERVAL_SECONDS = 60.0


def _file_size(path: Path) -> int:
    return path.stat().st_size


def _probe_readable(path: Path) -> None:
    """Raises `OSError` (typically `PermissionError` on Windows) while another process still
    holds the file in a mode that forbids reading it."""
    with open(path, "rb") as handle:
        handle.read(1)


@dataclass
class _Candidate:
    last_size: int = -1
    next_check: float = 0.0
    checks: int = 0
    failures: int = 0  # consecutive OSErrors (locked file, transient I/O error)
    slow_logged: bool = False


class _ReplayTracker:
    """Thread-safe bookkeeping shared by the observer thread (`offer`) and `watch_replays`'
    loop (everything else). Filesystem access (`file_size`, `probe_readable`) happens outside
    the lock, so the observer thread is never held up by a slow disk."""

    def __init__(
        self,
        known_paths: Iterable[str] | None = None,
        *,
        file_size: Callable[[Path], int] | None = None,
        probe_readable: Callable[[Path], None] | None = None,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._lock = threading.Lock()
        self._seen: set[str] = set(known_paths) if known_paths else set()
        self._pending: dict[str, _Candidate] = {}
        # Defaults looked up at call time, so tests can patch the module-level functions.
        self._file_size = file_size or (lambda path: _file_size(path))
        self._probe_readable = probe_readable or (lambda path: _probe_readable(path))
        self._clock = clock

    def offer(self, path: Path) -> bool:
        """Registers `path` as a candidate. False when it was already delivered or is already
        being checked."""
        key = str(path)
        with self._lock:
            if key in self._seen or key in self._pending:
                return False
            self._pending[key] = _Candidate(next_check=self._clock())
            return True

    def is_known(self, path: str) -> bool:
        with self._lock:
            return path in self._seen or path in self._pending

    def pending_count(self) -> int:
        with self._lock:
            return len(self._pending)

    def due(self) -> list[Path]:
        now = self._clock()
        with self._lock:
            return sorted(Path(key) for key, c in self._pending.items() if c.next_check <= now)

    def check(self, path: Path) -> bool:
        """One non-blocking readiness check. True when `path` is ready to hand over (still
        pending until `mark_delivered`); False when it was rescheduled or forgotten."""
        key = str(path)
        with self._lock:
            candidate = self._pending.get(key)
            if candidate is None:
                return False
            last_size = candidate.last_size
        try:
            size = self._file_size(path)
            stable = size > 0 and size == last_size
            if stable:
                self._probe_readable(path)
        except FileNotFoundError:
            logger.info("Replay file disappeared before it was ready: %s", path)
            with self._lock:
                self._pending.pop(key, None)
            return False
        except OSError as err:  # PermissionError included: still locked by the game
            logger.debug("Replay not readable yet (%s), will retry: %s", err, path)
            with self._lock:
                candidate = self._pending.get(key)
                if candidate is not None:
                    candidate.failures += 1
                    self._schedule(candidate, path, backoff=True)
            return False
        with self._lock:
            candidate = self._pending.get(key)
            if candidate is None:
                return False
            if stable:
                return True
            candidate.last_size = size
            candidate.failures = 0
            self._schedule(candidate, path, backoff=False)
        return False

    def retry_later(self, path: Path) -> None:
        """Keeps `path` pending (e.g. `on_replay_ready` raised) and re-checks it later."""
        with self._lock:
            candidate = self._pending.get(str(path))
            if candidate is not None:
                candidate.failures += 1
                candidate.last_size = -1
                self._schedule(candidate, path, backoff=True)

    def mark_delivered(self, path: Path) -> None:
        key = str(path)
        with self._lock:
            self._pending.pop(key, None)
            self._seen.add(key)

    def _schedule(self, candidate: _Candidate, path: Path, *, backoff: bool) -> None:
        # Caller holds the lock.
        candidate.checks += 1
        if backoff:
            delay = min(_RETRY_MAX_SECONDS, _STABILITY_POLL_SECONDS * (2 ** min(candidate.failures - 1, 16)))
        else:
            delay = _STABILITY_POLL_SECONDS
        if candidate.checks >= _STABILITY_MAX_POLLS:
            delay = max(delay, _RETRY_MAX_SECONDS)
            if not candidate.slow_logged:
                candidate.slow_logged = True
                logger.warning(
                    "Replay still not ready after %d checks, now re-checking every %.0fs: %s",
                    candidate.checks,
                    delay,
                    path,
                )
        candidate.next_check = self._clock() + delay


class _ReplayHandler(FileSystemEventHandler):
    """Runs on the observer thread: only registers candidates, never waits on the file."""

    def __init__(self, tracker: _ReplayTracker) -> None:
        self._tracker = tracker

    def _offer(self, src_path: str) -> None:
        if not src_path.endswith(".StormReplay"):
            return
        path = Path(src_path)
        if self._tracker.offer(path):
            logger.info("New replay detected: %s", path)

    def on_created(self, event: FileSystemEvent) -> None:
        if not event.is_directory:
            self._offer(str(event.src_path))

    def on_moved(self, event: FileSystemEvent) -> None:
        # A file written under a temporary name then renamed into place only shows up as a move.
        if not event.is_directory:
            self._offer(str(getattr(event, "dest_path", "") or ""))


def _scan_for_new_replays(replays_dir: Path, known: Container[str]) -> list[Path]:
    """Lists `.StormReplay` files in `replays_dir` whose path isn't in `known` (sorted, for a
    deterministic order). Doesn't mark anything: the caller offers them to its tracker."""
    try:
        current = {str(p) for p in replays_dir.glob("*.StormReplay")}
    except OSError as err:
        logger.warning("Could not scan %s for missed replays: %s", replays_dir, err)
        return []
    return [Path(p) for p in sorted(p for p in current if p not in known)]


class _TrackerView:
    """`Container` adapter so `_scan_for_new_replays` can test membership against the tracker."""

    def __init__(self, tracker: _ReplayTracker) -> None:
        self._tracker = tracker

    def __contains__(self, item: object) -> bool:
        return isinstance(item, str) and self._tracker.is_known(item)


def watch_replays(
    replays_dirs: Sequence[Path],
    on_replay_ready: Callable[[Path], None],
    stop_event: threading.Event | None = None,
    known_paths: Iterable[str] | None = None,
) -> None:
    """Blocks, calling `on_replay_ready(path)` for each new stable, readable `.StormReplay` file.

    Detection is primarily event-driven (via `watchdog`), backed by a
    re-scan of `replays_dir` every `_POLL_INTERVAL_SECONDS` in case a
    filesystem event was ever dropped -- see that constant's comment.
    `known_paths` should be every path the caller already accounted for
    (typically `_run_sync_loop`'s own startup scan, in app.py) so the first
    periodic re-scan doesn't immediately re-report every pre-existing
    replay as newly found.

    `on_replay_ready` is called from this function's own thread (never the observer's), one
    file at a time; it should be quick (the tray app just enqueues the file).

    Returns once `stop_event` is set (or on Ctrl+C, when run without one),
    stopping the underlying observer thread cleanly first. Passing a
    `stop_event` lets a caller running this on a background thread (e.g. the
    tray app) request a clean shutdown instead of relying on a signal.
    """
    tracker = _ReplayTracker(known_paths)
    handler = _ReplayHandler(tracker)
    observer = Observer()
    # One schedule per folder (every account, every queue subfolder -- see
    # accounts_discovery.watch_dirs), sharing a single tracker since paths
    # are absolute.
    for replays_dir in replays_dirs:
        observer.schedule(handler, str(replays_dir), recursive=False)
    observer.start()
    logger.info(
        "Watching %d folder(s) for new replays (re-scanning every %.0fs as a fallback)...",
        len(replays_dirs),
        _POLL_INTERVAL_SECONDS,
    )
    event = stop_event or threading.Event()
    known_view = _TrackerView(tracker)
    next_poll = time.monotonic() + _POLL_INTERVAL_SECONDS
    try:
        while not event.is_set():
            event.wait(_TICK_SECONDS)
            if event.is_set():
                break
            if time.monotonic() >= next_poll:
                next_poll = time.monotonic() + _POLL_INTERVAL_SECONDS
                for replays_dir in replays_dirs:
                    for path in _scan_for_new_replays(replays_dir, known_view):
                        if tracker.offer(path):
                            logger.info("Periodic scan found a replay the watcher missed: %s", path)
            for path in tracker.due():
                if event.is_set():
                    break
                if not tracker.check(path):
                    continue
                try:
                    on_replay_ready(path)
                except Exception:  # noqa: BLE001 -- keep watching; retry this file later
                    logger.exception("Handing over replay %s failed, will retry", path)
                    tracker.retry_later(path)
                    continue
                tracker.mark_delivered(path)
    except KeyboardInterrupt:
        pass
    finally:
        observer.stop()
        observer.join()
        logger.info("Stopped watching %d folder(s)", len(replays_dirs))
