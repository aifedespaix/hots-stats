import contextlib
import threading
import time
from pathlib import Path
from unittest.mock import patch

from src import watcher as watcher_module
from src.watcher import _ReplayHandler, _ReplayTracker, _scan_for_new_replays, watch_replays


def _touch(tmp_path: Path, name: str, content: bytes = b"data") -> Path:
    path = tmp_path / name
    path.write_bytes(content)
    return path


def _wait_until(predicate, timeout: float = 5.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("condition never became true")


# -- _scan_for_new_replays (the periodic-poll fallback, in isolation) -------


def test_scan_for_new_replays_ignores_known_paths(tmp_path):
    a = _touch(tmp_path, "A.StormReplay")

    found = _scan_for_new_replays(tmp_path, {str(a)})

    assert found == []


def test_scan_for_new_replays_returns_unknown_files_sorted_without_marking_them(tmp_path):
    b = _touch(tmp_path, "B.StormReplay")
    a = _touch(tmp_path, "A.StormReplay")
    known: set[str] = set()

    found = _scan_for_new_replays(tmp_path, known)

    assert found == [a, b]
    assert known == set()  # marking is the tracker's job, once the file was handed over


def test_scan_for_new_replays_ignores_non_replay_files(tmp_path):
    _touch(tmp_path, "notes.txt")

    found = _scan_for_new_replays(tmp_path, set())

    assert found == []


# -- _ReplayTracker (readiness checks, with a fake filesystem and clock) -----


class FakeFs:
    def __init__(self) -> None:
        self.sizes: dict[str, int] = {}
        self.locked: set[str] = set()
        self.now = 0.0

    def file_size(self, path: Path) -> int:
        if str(path) not in self.sizes:
            raise FileNotFoundError(path)
        return self.sizes[str(path)]

    def probe_readable(self, path: Path) -> None:
        if str(path) in self.locked:
            raise PermissionError(13, "The process cannot access the file", str(path))

    def tracker(self, known=None) -> _ReplayTracker:
        return _ReplayTracker(
            known, file_size=self.file_size, probe_readable=self.probe_readable, clock=lambda: self.now
        )


def _advance_until_ready(fs: FakeFs, tracker: _ReplayTracker, path: Path, max_seconds: float = 600) -> float:
    """Ticks the fake clock second by second, checking `path` whenever it's due; returns the
    fake time at which it became ready."""
    start = fs.now
    while fs.now - start <= max_seconds:
        if path in tracker.due() and tracker.check(path):
            return fs.now
        fs.now += 1.0
    raise AssertionError("never became ready")


R = Path("C:/Replays/Multiplayer/Game.StormReplay")


def test_tracker_needs_the_same_non_zero_size_twice():
    fs = FakeFs()
    fs.sizes[str(R)] = 0
    t = fs.tracker()
    assert t.offer(R)

    assert t.check(R) is False  # empty file: never "stable"
    fs.now += 1
    fs.sizes[str(R)] = 100
    assert t.check(R) is False  # first time this size is seen
    fs.now += 1
    fs.sizes[str(R)] = 200
    assert t.check(R) is False  # still growing
    fs.now += 1
    assert t.check(R) is True


def test_tracker_does_not_check_before_the_next_poll_is_due():
    fs = FakeFs()
    fs.sizes[str(R)] = 100
    t = fs.tracker()
    t.offer(R)
    assert t.due() == [R]
    t.check(R)
    assert t.due() == []
    fs.now += 1.0
    assert t.due() == [R]


def test_tracker_offer_is_idempotent_and_ignores_known_paths():
    fs = FakeFs()
    t = fs.tracker(known={str(R)})
    assert t.offer(R) is False
    other = Path("C:/Replays/Other.StormReplay")
    assert t.offer(other) is True
    assert t.offer(other) is False


def test_tracker_marks_seen_only_once_delivered():
    fs = FakeFs()
    fs.sizes[str(R)] = 100
    t = fs.tracker()
    t.offer(R)
    _advance_until_ready(fs, t, R)
    assert t.pending_count() == 1  # ready, but not handed over yet
    t.mark_delivered(R)
    assert t.pending_count() == 0
    assert t.offer(R) is False  # never offered again this run


def test_a_locked_file_is_rescheduled_with_backoff_not_dropped():
    fs = FakeFs()
    fs.sizes[str(R)] = 100
    fs.locked.add(str(R))
    t = fs.tracker()
    t.offer(R)
    t.check(R)  # records the size
    fs.now += 1
    assert t.check(R) is False  # stable, but the game still holds the handle
    assert t.pending_count() == 1
    # Backoff: not due again right after the next poll interval...
    fs.now += 1
    assert t.check(R) is False
    fs.now += 1.5
    assert t.due() == []
    # ...but still retried, and delivered once the handle is released.
    fs.locked.clear()
    _advance_until_ready(fs, t, R)


def test_an_oserror_on_stat_reschedules_the_file():
    fs = FakeFs()
    t = fs.tracker()
    t.offer(R)

    calls = {"n": 0}

    def flaky_size(path: Path) -> int:
        calls["n"] += 1
        if calls["n"] <= 3:
            raise OSError(5, "Access is denied")
        return 100

    t._file_size = flaky_size
    _advance_until_ready(fs, t, R)
    assert calls["n"] >= 5


def test_a_file_that_never_stabilizes_is_still_retried_slowly():
    fs = FakeFs()
    t = fs.tracker()
    t.offer(R)
    size = 0
    for _ in range(200):
        size += 10
        fs.sizes[str(R)] = size
        if R in t.due():
            assert t.check(R) is False
        fs.now += 1
    assert t.pending_count() == 1  # never abandoned
    _advance_until_ready(fs, t, R)  # stops growing -> delivered


def test_a_vanished_file_is_forgotten_but_can_come_back():
    fs = FakeFs()
    t = fs.tracker()
    t.offer(R)
    assert t.check(R) is False  # FileNotFoundError
    assert t.pending_count() == 0
    assert t.offer(R) is True


def test_retry_later_keeps_the_file_pending():
    fs = FakeFs()
    fs.sizes[str(R)] = 100
    t = fs.tracker()
    t.offer(R)
    _advance_until_ready(fs, t, R)
    t.retry_later(R)
    assert t.pending_count() == 1
    assert t.due() == []
    _advance_until_ready(fs, t, R)


# -- watch_replays wiring ----------------------------------------------------


@contextlib.contextmanager
def _fast():
    with patch("src.watcher._STABILITY_POLL_SECONDS", 0.02), patch("src.watcher._TICK_SECONDS", 0.01):
        yield


def test_watch_replays_does_not_redispatch_known_paths_on_first_poll(tmp_path):
    """Regression test: without seeding `known_paths`, the first periodic
    poll would treat every pre-existing replay (already ingested by
    `_run_sync_loop`'s startup scan) as newly found and re-dispatch it."""
    existing = _touch(tmp_path, "Existing.StormReplay")
    ready: list[Path] = []
    stop_event = threading.Event()

    with _fast(), patch("src.watcher._POLL_INTERVAL_SECONDS", 0.05):
        thread = threading.Thread(
            target=watch_replays,
            args=([tmp_path],),
            kwargs={
                "on_replay_ready": ready.append,
                "stop_event": stop_event,
                "known_paths": {str(existing)},
            },
        )
        thread.start()
        time.sleep(0.3)  # several poll cycles
        stop_event.set()
        thread.join(timeout=5)

    assert ready == []


def test_watch_replays_poll_detects_a_file_the_observer_never_reported(tmp_path):
    """Forces detection through the periodic-poll path alone, by making the
    `watchdog` observer a no-op -- simulating a dropped filesystem event
    (observed in practice on Windows). The periodic re-scan must still find
    the file and report it exactly once."""
    ready: list[Path] = []
    stop_event = threading.Event()
    missed = _touch(tmp_path, "Missed.StormReplay")

    class _NoOpObserver:
        def schedule(self, *args, **kwargs):
            pass

        def start(self):
            pass

        def stop(self):
            pass

        def join(self):
            pass

    with patch("src.watcher.Observer", _NoOpObserver), _fast(), patch("src.watcher._POLL_INTERVAL_SECONDS", 0.05):
        thread = threading.Thread(
            target=watch_replays,
            args=([tmp_path],),
            kwargs={"on_replay_ready": ready.append, "stop_event": stop_event},
        )
        thread.start()
        _wait_until(lambda: ready)
        stop_event.set()
        thread.join(timeout=5)

    assert ready == [missed]


def test_watch_replays_detects_a_new_file_via_filesystem_event(tmp_path):
    """The normal (non-fallback) path still works: a file created while
    watching is reported without waiting for a poll cycle."""
    ready: list[Path] = []
    stop_event = threading.Event()

    with _fast(), patch("src.watcher._POLL_INTERVAL_SECONDS", 3600):  # keep the poll from firing during the test
        thread = threading.Thread(
            target=watch_replays,
            args=([tmp_path],),
            kwargs={"on_replay_ready": ready.append, "stop_event": stop_event},
        )
        thread.start()
        time.sleep(0.2)  # let the observer start watching before we create the file
        new_file = _touch(tmp_path, "New.StormReplay")
        _wait_until(lambda: ready)
        stop_event.set()
        thread.join(timeout=5)

    assert ready == [new_file]


def test_observer_handler_never_blocks_on_the_file(tmp_path):
    """The handler runs on watchdog's observer thread: it must only register the candidate
    (no stat/sleep), even for a file that is still being written."""
    tracker = _ReplayTracker(file_size=lambda p: (_ for _ in ()).throw(AssertionError("stat on observer thread")))
    handler = _ReplayHandler(tracker)

    class Ev:
        is_directory = False
        src_path = str(tmp_path / "New.StormReplay")

    started = time.monotonic()
    handler.on_created(Ev())
    assert time.monotonic() - started < 0.1
    assert tracker.pending_count() == 1


def test_watch_replays_retries_a_locked_file_instead_of_abandoning_it(tmp_path):
    """Regression: a replay that wasn't ready in time used to be marked seen anyway, and was
    never retried until the daemon restarted."""
    ready: list[Path] = []
    stop_event = threading.Event()
    locked = {"on": True}
    real_probe = watcher_module._probe_readable

    def probe(path: Path) -> None:
        if locked["on"]:
            raise PermissionError(13, "locked by HeroesOfTheStorm.exe", str(path))
        real_probe(path)

    with _fast(), patch("src.watcher._RETRY_MAX_SECONDS", 0.05), patch(
        "src.watcher._POLL_INTERVAL_SECONDS", 3600
    ), patch("src.watcher._probe_readable", probe):
        thread = threading.Thread(
            target=watch_replays,
            args=([tmp_path],),
            kwargs={"on_replay_ready": ready.append, "stop_event": stop_event},
        )
        thread.start()
        time.sleep(0.2)
        new_file = _touch(tmp_path, "Locked.StormReplay")
        time.sleep(0.5)  # many checks while locked
        assert ready == []
        locked["on"] = False
        _wait_until(lambda: ready)
        stop_event.set()
        thread.join(timeout=5)

    assert ready == [new_file]


def test_watch_replays_retries_when_the_callback_raises(tmp_path):
    ready: list[Path] = []
    calls = {"n": 0}
    stop_event = threading.Event()

    def flaky(path: Path) -> None:
        calls["n"] += 1
        if calls["n"] == 1:
            raise RuntimeError("boom")
        ready.append(path)

    existing = _touch(tmp_path, "Flaky.StormReplay")
    with _fast(), patch("src.watcher._RETRY_MAX_SECONDS", 0.05), patch("src.watcher._POLL_INTERVAL_SECONDS", 0.05):
        thread = threading.Thread(
            target=watch_replays,
            args=([tmp_path],),
            kwargs={"on_replay_ready": flaky, "stop_event": stop_event},
        )
        thread.start()
        _wait_until(lambda: ready)
        time.sleep(0.2)  # several more poll cycles: delivered exactly once
        stop_event.set()
        thread.join(timeout=5)

    assert ready == [existing]
    assert calls["n"] == 2
