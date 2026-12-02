import sys
import threading
import time
from unittest.mock import MagicMock, patch

import pytest

from src import app, constants
from src.accounts_discovery import WatchDir
from src.app import (
    _PERSISTENT_FAILURE_THRESHOLD,
    _DaemonRunner,
    _run_sync_loop,
    _sync_api_version,
)
from src.config import Config
from src.status import StatusTracker
from src.sync_state import SyncState


def _touch_replay(tmp_path, name: str):
    path = tmp_path / name
    path.write_bytes(b"")
    return path


class _RecordingScheduler:
    """Stands in for UploadScheduler: records what `_run_sync_loop` hands it."""

    def __init__(self) -> None:
        self.backlog: list = []
        self.new: list = []

    def enqueue_backlog(self, items) -> None:
        self.backlog.extend(items)

    def enqueue_new(self, path, toon) -> None:
        self.new.append(path)


def test_run_sync_loop_ingests_existing_replays_before_watching(tmp_path):
    """Regression test for the bug this branch fixes: a folder that already
    had replays in it before the daemon was ever configured must still get
    them uploaded, not just future ones."""
    a = _touch_replay(tmp_path, "A.StormReplay")
    b = _touch_replay(tmp_path, "B.StormReplay")
    scheduler = _RecordingScheduler()
    status = StatusTracker()
    stop_event = threading.Event()

    with patch("src.app.watch_replays") as watch:
        _run_sync_loop([WatchDir(tmp_path, None)], scheduler, stop_event, status)

    assert sorted(p for p, _ in scheduler.backlog) == sorted([a, b])
    assert status.snapshot().found == 2
    watch.assert_called_once()
    # Every watch dir is handed over at once (multi-account support), not
    # as one path per call.
    assert watch.call_args.args[0] == [tmp_path]
    assert watch.call_args.kwargs["stop_event"] is stop_event


def test_run_sync_loop_calls_on_initial_scan_once_with_the_found_count(tmp_path):
    _touch_replay(tmp_path, "A.StormReplay")
    _touch_replay(tmp_path, "B.StormReplay")
    status = StatusTracker()
    stop_event = threading.Event()
    on_initial_scan = MagicMock()

    with patch("src.app.watch_replays"):
        _run_sync_loop(
            [WatchDir(tmp_path, None)], _RecordingScheduler(), stop_event, status, on_initial_scan=on_initial_scan
        )

    on_initial_scan.assert_called_once_with(2)


def test_run_sync_loop_calls_on_initial_scan_with_zero_when_folder_is_empty(tmp_path):
    status = StatusTracker()
    stop_event = threading.Event()
    on_initial_scan = MagicMock()

    with patch("src.app.watch_replays"):
        _run_sync_loop(
            [WatchDir(tmp_path, None)], _RecordingScheduler(), stop_event, status, on_initial_scan=on_initial_scan
        )

    on_initial_scan.assert_called_once_with(0)


def test_run_sync_loop_stops_early_when_stop_event_set(tmp_path):
    _touch_replay(tmp_path, "A.StormReplay")
    _touch_replay(tmp_path, "B.StormReplay")
    scheduler = _RecordingScheduler()
    status = StatusTracker()
    stop_event = threading.Event()
    stop_event.set()

    with patch("src.app.watch_replays") as watch:
        _run_sync_loop([WatchDir(tmp_path, None)], scheduler, stop_event, status)

    assert scheduler.backlog == []
    assert status.snapshot().found == 2  # still reported, just not ingested
    watch.assert_not_called()


def test_run_sync_loop_new_replay_callback_bumps_found_and_ingests(tmp_path):
    scheduler = _RecordingScheduler()
    status = StatusTracker()
    stop_event = threading.Event()

    with patch("src.app.watch_replays") as watch:
        _run_sync_loop([WatchDir(tmp_path, None)], scheduler, stop_event, status)
        on_replay_ready = watch.call_args.kwargs["on_replay_ready"]
        new_file = tmp_path / "New.StormReplay"
        on_replay_ready(new_file)

    assert scheduler.new == [new_file]
    assert status.snapshot().found == 1


def _mark_known(sync_state: SyncState, path, replay_hash: str, parser_version: str) -> None:
    stat = path.stat()
    sync_state.cache_hash(str(path), stat.st_size, stat.st_mtime, replay_hash)
    sync_state.mark_synced(replay_hash, parser_version, file_path=str(path))


def test_run_sync_loop_does_not_enqueue_replays_already_up_to_date(tmp_path):
    """100 synced replays on disk must not each cost a backlog slot (and a 1 s pause)."""
    sync_state = SyncState(tmp_path / "s.db")
    for i in range(100):
        _mark_known(sync_state, _touch_replay(tmp_path, f"S{i}.StormReplay"), f"hash{i}", constants.PARSER_VERSION)
    stale = _touch_replay(tmp_path, "Stale.StormReplay")
    _mark_known(sync_state, stale, "stalehash", "0.1")
    fresh = _touch_replay(tmp_path, "Fresh.StormReplay")  # never seen: no cached hash
    scheduler = _RecordingScheduler()
    status = StatusTracker()
    on_initial_scan = MagicMock()

    with patch("src.app.watch_replays"):
        _run_sync_loop(
            [WatchDir(tmp_path, None)],
            scheduler,
            threading.Event(),
            status,
            sync_state,
            on_initial_scan=on_initial_scan,
        )

    assert sorted(p for p, _ in scheduler.backlog) == sorted([stale, fresh])
    assert status.snapshot().found == 102
    on_initial_scan.assert_called_once_with(102)


def test_run_sync_loop_does_not_enqueue_replays_whose_parse_retry_budget_is_spent(tmp_path):
    sync_state = SyncState(tmp_path / "s.db")
    path = _touch_replay(tmp_path, "Broken.StormReplay")
    stat = path.stat()
    sync_state.cache_hash(str(path), stat.st_size, stat.st_mtime, "brokenhash")
    for _ in range(constants.MAX_PARSE_RETRY_ATTEMPTS):
        sync_state.mark_parse_error("brokenhash", str(path), "boom", None, constants.parse_attempt_key())
    scheduler = _RecordingScheduler()

    with patch("src.app.watch_replays"):
        _run_sync_loop([WatchDir(tmp_path, None)], scheduler, threading.Event(), StatusTracker(), sync_state)

    assert scheduler.backlog == []


def test_run_sync_loop_with_real_scheduler_shows_no_pending_rows_for_synced_replays(tmp_path):
    from src.upload_scheduler import UploadScheduler

    sync_state = SyncState(tmp_path / "s.db")
    for i in range(10):
        _mark_known(sync_state, _touch_replay(tmp_path, f"S{i}.StormReplay"), f"h{i}", constants.PARSER_VERSION)
    scheduler = UploadScheduler(
        lambda p, t: None, stop_event=threading.Event(), is_game_running=lambda: False
    )

    with patch("src.app.watch_replays"):
        _run_sync_loop([WatchDir(tmp_path, None)], scheduler, threading.Event(), StatusTracker(), sync_state)

    assert scheduler.snapshot().live == {}


def _config(tmp_path) -> Config:
    return Config(
        api_base_url="https://api.example.com",
        access_token="hots_pat_abc",
        hots_dir=None,
        extra_replay_dirs=(tmp_path,),
    )


def test_sync_api_version_invalidates_stale_replays(tmp_path):
    sync_state = SyncState(tmp_path / "sync_state.db")
    sync_state.mark_synced("old", "1.0", file_path="a")

    with patch(
        "src.app.api_client.fetch_version",
        return_value={"apiVersion": "1.5.0", "minParserVersion": "1.1"},
    ):
        api_version = _sync_api_version(_config(tmp_path), sync_state)

    assert api_version == "1.5.0"
    assert sync_state.is_up_to_date("old", "1.0") is False
    assert sync_state.get_meta("api_version") == "1.5.0"


def test_sync_api_version_remembers_the_api_minimum_parser_version(tmp_path):
    state = SyncState(tmp_path / "s.db")
    info = {"apiVersion": "9", "minParserVersion": "1.16", "dataResetAt": None}
    with patch("src.app.api_client.fetch_version", return_value=info):
        _sync_api_version(_config(tmp_path), state)
    assert state.get_meta("min_parser_version") == "1.16"


def test_sync_api_version_leaves_state_untouched_when_api_unreachable(tmp_path):
    sync_state = SyncState(tmp_path / "sync_state.db")
    sync_state.mark_synced("old", "1.0", file_path="a")
    sync_state.set_meta("api_version", "1.4.0")

    with patch("src.app.api_client.fetch_version", return_value=None):
        api_version = _sync_api_version(_config(tmp_path), sync_state)

    assert api_version == "1.4.0"  # falls back to the last known value
    assert sync_state.is_up_to_date("old", "1.0") is True


def test_sync_api_version_keeps_replays_at_or_above_min_version(tmp_path):
    sync_state = SyncState(tmp_path / "sync_state.db")
    sync_state.mark_synced("current", "1.1", file_path="a")

    with patch(
        "src.app.api_client.fetch_version",
        return_value={"apiVersion": "1.5.0", "minParserVersion": "1.1"},
    ):
        _sync_api_version(_config(tmp_path), sync_state)

    assert sync_state.is_up_to_date("current", "1.1") is True


def test_sync_api_version_wipes_on_first_sighting_of_data_reset_at(tmp_path):
    """Regression test: an install that has synced replays before but has
    never yet recorded a `dataResetAt` locally (i.e. this is the first time
    this account ever hit "Réinitialiser mes données") must still wipe its
    local state on the first startup that observes it -- "never seen
    locally" is not the same as "nothing to wipe". Previously this was
    (wrongly) treated as a no-op, so a first-ever reset silently never
    resynced anything until the user manually deleted their local appdata."""
    sync_state = SyncState(tmp_path / "sync_state.db")
    sync_state.mark_synced("old", "1.0", file_path="a")

    with patch(
        "src.app.api_client.fetch_version",
        return_value={"apiVersion": "1.5.0", "minParserVersion": "1.0", "dataResetAt": "2026-08-12T10:00:00Z"},
    ):
        _sync_api_version(_config(tmp_path), sync_state)

    assert sync_state.is_up_to_date("old", "1.0") is False
    assert sync_state.get_meta("data_reset_at") == "2026-08-12T10:00:00Z"


def test_sync_api_version_first_sighting_is_a_noop_on_a_fresh_install(tmp_path):
    """A genuinely fresh install (empty sync-state table, nothing ever
    synced) seeing a `dataResetAt` for the first time still "wipes", but
    there's nothing to wipe -- just confirms this doesn't error and records
    the value for future comparisons."""
    sync_state = SyncState(tmp_path / "sync_state.db")

    with patch(
        "src.app.api_client.fetch_version",
        return_value={"apiVersion": "1.5.0", "minParserVersion": "1.0", "dataResetAt": "2026-08-12T10:00:00Z"},
    ):
        _sync_api_version(_config(tmp_path), sync_state)

    assert sync_state.get_meta("data_reset_at") == "2026-08-12T10:00:00Z"


def test_sync_api_version_wipes_everything_when_data_reset_at_changes(tmp_path):
    sync_state = SyncState(tmp_path / "sync_state.db")
    sync_state.mark_synced("old", "1.0", file_path="a")
    sync_state.set_meta("data_reset_at", "2026-08-01T10:00:00Z")

    with patch(
        "src.app.api_client.fetch_version",
        return_value={"apiVersion": "1.5.0", "minParserVersion": "1.0", "dataResetAt": "2026-08-12T10:00:00Z"},
    ):
        _sync_api_version(_config(tmp_path), sync_state)

    assert sync_state.is_up_to_date("old", "1.0") is False
    assert sync_state.get_meta("data_reset_at") == "2026-08-12T10:00:00Z"


def test_sync_api_version_does_not_rewipe_on_unchanged_data_reset_at(tmp_path):
    sync_state = SyncState(tmp_path / "sync_state.db")
    sync_state.set_meta("data_reset_at", "2026-08-12T10:00:00Z")
    sync_state.mark_synced("current", "1.0", file_path="a")

    with patch(
        "src.app.api_client.fetch_version",
        return_value={"apiVersion": "1.5.0", "minParserVersion": "1.0", "dataResetAt": "2026-08-12T10:00:00Z"},
    ):
        _sync_api_version(_config(tmp_path), sync_state)

    assert sync_state.is_up_to_date("current", "1.0") is True


def _wait_until(predicate, timeout: float = 2.0) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("condition never became true")


def test_trigger_draft_capture_is_noop_before_any_client_is_set():
    runner = _DaemonRunner()

    with patch("src.app.draft_capture.capture_and_submit") as capture:
        runner.trigger_draft_capture()
        time.sleep(0.05)

    capture.assert_not_called()


def test_trigger_draft_capture_spawns_thread_with_current_client():
    runner = _DaemonRunner()
    fake_client = MagicMock()
    runner._client = fake_client

    with patch("src.app.draft_capture.capture_and_submit") as capture:
        runner.trigger_draft_capture()
        _wait_until(lambda: capture.called)

    capture.assert_called_once_with(fake_client, coordinator=runner.draft_capture_status)


# -- proactive tray notifications (tasks/daemon-audit-2026-08-12.md, 2.1) ----


def _fail_once(runner: _DaemonRunner, name: str) -> None:
    runner.status.start_syncing(name)
    runner.status.finish_syncing(name, ok=False, error="boom")
    runner._maybe_notify_persistent_failure()


def test_maybe_notify_persistent_failure_fires_once_at_the_threshold():
    runner = _DaemonRunner()
    notify = MagicMock()
    runner.set_tray_notify(notify)

    for i in range(_PERSISTENT_FAILURE_THRESHOLD - 1):
        _fail_once(runner, f"g{i}")
    notify.assert_not_called()  # not yet -- one short of the threshold

    _fail_once(runner, "g-threshold")
    notify.assert_called_once()

    # Further failures past the threshold don't repeat the toast.
    _fail_once(runner, "g-extra")
    notify.assert_called_once()


def test_maybe_notify_persistent_failure_resets_after_a_success():
    """A run of failures crossing the threshold, then recovering, then
    failing again just as many times must notify twice -- once per distinct
    incident -- not stay silently suppressed forever after the first one."""
    runner = _DaemonRunner()
    notify = MagicMock()
    runner.set_tray_notify(notify)

    for i in range(_PERSISTENT_FAILURE_THRESHOLD):
        _fail_once(runner, f"g{i}")
    notify.assert_called_once()

    runner.status.start_syncing("ok")
    runner.status.finish_syncing("ok", ok=True)
    runner._maybe_notify_persistent_failure()

    for i in range(_PERSISTENT_FAILURE_THRESHOLD):
        _fail_once(runner, f"h{i}")

    assert notify.call_count == 2


def test_maybe_notify_persistent_failure_is_a_noop_without_a_tray():
    """A `_DaemonRunner` that never had `set_tray_notify` called (every
    headless test constructing one directly, same as before this feature
    existed) must not raise just because failures accumulate."""
    runner = _DaemonRunner()
    for i in range(_PERSISTENT_FAILURE_THRESHOLD + 2):
        _fail_once(runner, f"g{i}")  # no exception


def _wait_until_called(mock: MagicMock, timeout: float = 2.0) -> None:
    _wait_until(lambda: mock.called, timeout)


def test_start_announces_initial_scan_when_requested(tmp_path):
    config = Config(
        api_base_url="https://api.example.com",
        access_token="hots_pat_abc",
        hots_dir=None,
        extra_replay_dirs=(tmp_path,),
        draft_feature_enabled=False,  # keeps this test off the real `keyboard` hook
    )
    runner = _DaemonRunner()
    notify = MagicMock()
    runner.set_tray_notify(notify)

    with patch("src.app.SyncState"), patch("src.app.api_client.fetch_version", return_value=None):
        with patch("src.app._run_sync_loop") as run_sync_loop:
            runner.start(config, announce_initial_scan=True)
            _wait_until_called(run_sync_loop)
            on_initial_scan = run_sync_loop.call_args.kwargs["on_initial_scan"]
            on_initial_scan(3)
        runner.stop()

    notify.assert_called_once()
    assert "3 replay" in notify.call_args.args[0]


def test_start_without_announce_initial_scan_does_not_notify(tmp_path):
    config = Config(
        api_base_url="https://api.example.com",
        access_token="hots_pat_abc",
        hots_dir=None,
        extra_replay_dirs=(tmp_path,),
        draft_feature_enabled=False,
    )
    runner = _DaemonRunner()
    notify = MagicMock()
    runner.set_tray_notify(notify)

    with patch("src.app.SyncState"), patch("src.app.api_client.fetch_version", return_value=None):
        with patch("src.app._run_sync_loop") as run_sync_loop:
            runner.start(config)  # announce_initial_scan defaults to False
            _wait_until_called(run_sync_loop)
            on_initial_scan = run_sync_loop.call_args.kwargs["on_initial_scan"]
            on_initial_scan(3)
        runner.stop()

    notify.assert_not_called()


def test_start_does_not_announce_an_empty_initial_scan(tmp_path):
    """A first run whose replays folder is empty has nothing to report --
    the toast exists to reassure the player their existing replays are being
    picked up, not to fire unconditionally on every first launch."""
    config = Config(
        api_base_url="https://api.example.com",
        access_token="hots_pat_abc",
        hots_dir=None,
        extra_replay_dirs=(tmp_path,),
        draft_feature_enabled=False,
    )
    runner = _DaemonRunner()
    notify = MagicMock()
    runner.set_tray_notify(notify)

    with patch("src.app.SyncState"), patch("src.app.api_client.fetch_version", return_value=None):
        with patch("src.app._run_sync_loop") as run_sync_loop:
            runner.start(config, announce_initial_scan=True)
            _wait_until_called(run_sync_loop)
            on_initial_scan = run_sync_loop.call_args.kwargs["on_initial_scan"]
            on_initial_scan(0)
        runner.stop()

    notify.assert_not_called()


# -- worker thread priority lowering (tasks/daemon-ux-reliability-overhaul.md, task 5) ----


def test_lower_worker_priority_calls_set_thread_priority_on_windows(monkeypatch):
    monkeypatch.setattr(app.sys, "platform", "win32")
    fake_ctypes = MagicMock()
    fake_ctypes.windll.kernel32.SetThreadPriority.return_value = 1
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    app._lower_worker_priority()

    fake_ctypes.windll.kernel32.SetThreadPriority.assert_called_once()
    _handle, priority = fake_ctypes.windll.kernel32.SetThreadPriority.call_args.args
    assert priority == -1  # THREAD_PRIORITY_BELOW_NORMAL


def test_lower_worker_priority_is_a_noop_off_windows(monkeypatch):
    monkeypatch.setattr(app.sys, "platform", "linux")
    fake_ctypes = MagicMock()
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    app._lower_worker_priority()  # must not raise

    fake_ctypes.windll.kernel32.SetThreadPriority.assert_not_called()


def test_lower_worker_priority_swallows_a_failed_call(monkeypatch):
    monkeypatch.setattr(app.sys, "platform", "win32")
    fake_ctypes = MagicMock()
    fake_ctypes.windll.kernel32.SetThreadPriority.return_value = 0
    fake_ctypes.WinError.return_value = OSError("access denied")
    monkeypatch.setitem(sys.modules, "ctypes", fake_ctypes)

    app._lower_worker_priority()  # must not raise


def test_start_builds_the_upload_scheduler_with_the_priority_hook(tmp_path):
    config = Config(
        api_base_url="https://api.example.com",
        access_token="hots_pat_abc",
        hots_dir=None,
        extra_replay_dirs=(tmp_path,),
        draft_feature_enabled=False,  # keeps this test off the real `keyboard` hook
    )
    runner = _DaemonRunner()

    with patch("src.app.SyncState"), patch("src.app.UploadScheduler") as scheduler_cls:
        with patch("src.app._run_sync_loop"), patch("src.app.api_client.fetch_version", return_value=None):
            runner.start(config)
            runner.stop()

    assert scheduler_cls.call_args.kwargs["on_thread_start"] is app._lower_worker_priority
    scheduler_cls.return_value.start.assert_called_once()
    scheduler_cls.return_value.stop.assert_called_once()
    assert runner.scheduler is None


def test_stop_stops_the_scheduler_before_persisting_and_uninstalls_the_handler_last():
    runner = _DaemonRunner()
    calls: list[str] = []
    runner.hotkey_manager = MagicMock()
    runner.scheduler = MagicMock()
    runner.scheduler.stop.side_effect = lambda *a, **k: calls.append("scheduler.stop")
    runner._reporter = MagicMock()
    runner._reporter.persist_pending.side_effect = lambda: calls.append("persist")
    runner._log_handler = MagicMock()

    with patch("src.app.uninstall_logging_handler", side_effect=lambda h: calls.append("uninstall")):
        runner.stop()

    assert calls == ["scheduler.stop", "persist", "uninstall"]


def test_daemon_runner_start_and_stop_never_overlap():
    import threading
    import time
    from unittest import mock

    runner = _DaemonRunner()
    inside = []
    overlaps = []

    def slow_stop(timeout=10.0):
        inside.append(1)
        if len(inside) > 1:
            overlaps.append(1)
        time.sleep(0.15)
        inside.pop()

    with mock.patch.object(runner, "_stop_locked", slow_stop):
        threads = [threading.Thread(target=runner.stop) for _ in range(3)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
    assert overlaps == []


def test_log_fallback_build_only_mentions_builds_past_the_bundled_decoders(caplog):
    from src.app import KNOWN_PROTOCOL_BUILDS, _log_fallback_build

    newest = max(KNOWN_PROTOCOL_BUILDS)
    with caplog.at_level("INFO", logger="src.app"):
        _log_fallback_build(newest)
        _log_fallback_build(None)
        _log_fallback_build("99999")
        assert caplog.records == []
        _log_fallback_build(newest + 1)
    assert [str(newest + 1) in r.getMessage() for r in caplog.records] == [True]


# -- daemon version gate (MIN_DAEMON_VERSION) ---------------------------------


def _runner_with_scheduler():
    from src.upload_scheduler import UploadScheduler

    runner = _DaemonRunner()
    runner.scheduler = UploadScheduler(
        lambda *_: None, stop_event=threading.Event(), is_game_running=lambda: False, wait=lambda _s: None
    )
    notes: list[str] = []
    titles: list[str] = []
    installs: list[bool] = []
    runner.set_tray_notify(lambda message, _title: notes.append(message))
    runner.set_tray_title(titles.append)
    runner.set_update_trigger(installs.append)
    return runner, notes, titles, installs


def test_a_minimum_above_this_daemon_holds_uploads_notifies_once_and_forces_an_update(monkeypatch):
    runner, notes, titles, installs = _runner_with_scheduler()
    monkeypatch.setattr("src.app.updater.IS_FROZEN", True)
    monkeypatch.setattr("src.app.is_auto_update_enabled", lambda: True)
    too_new = "999.0.0"

    runner._refresh_daemon_version_requirement({"minDaemonVersion": too_new})
    runner._refresh_daemon_version_requirement({"minDaemonVersion": too_new})

    assert runner.scheduler.snapshot().blocked == "outdated"
    assert runner.scheduler.snapshot().required_daemon_version == too_new
    assert len(notes) == 1 and f"v{constants.APP_VERSION}" in notes[0] and too_new in notes[0]
    assert titles == ["HotS Analytics - mise à jour requise"]
    assert installs == [True]


def test_with_auto_update_off_the_forced_check_only_offers_the_update(monkeypatch):
    runner, notes, _titles, installs = _runner_with_scheduler()
    monkeypatch.setattr("src.app.updater.IS_FROZEN", True)
    monkeypatch.setattr("src.app.is_auto_update_enabled", lambda: False)

    runner._on_daemon_outdated("999.0.0")

    assert installs == [False]
    assert "ouvrez les paramètres" in notes[0]


def test_the_hold_lifts_when_the_api_accepts_this_daemon_again(monkeypatch):
    runner, _notes, titles, _installs = _runner_with_scheduler()
    monkeypatch.setattr("src.app.updater.IS_FROZEN", False)
    runner.scheduler.set_outdated("999.0.0")

    runner._refresh_daemon_version_requirement({})  # an API that announces nothing changes nothing
    assert runner.scheduler.outdated

    runner._refresh_daemon_version_requirement({"minDaemonVersion": constants.APP_VERSION})
    assert not runner.scheduler.outdated
    assert titles[-1] == "HotS Analytics - synchronisation active"


def test_a_426_from_the_scheduler_goes_through_the_same_notification(monkeypatch):
    runner, notes, titles, installs = _runner_with_scheduler()
    monkeypatch.setattr("src.app.updater.IS_FROZEN", False)  # dev run: no Velopack install to update

    runner._on_daemon_outdated(None)

    assert len(notes) == 1
    assert titles == ["HotS Analytics - mise à jour requise"]
    assert installs == []


# -- retracted releases (a bad beta) ------------------------------------------------


@pytest.fixture
def _no_retractions():
    """The updater's retracted set is module state: start and end every test with none."""
    from src import updater

    updater.set_retracted_versions([])
    yield
    updater.set_retracted_versions([])


def test_a_retracted_own_version_notifies_once_and_forces_the_rollback(monkeypatch, _no_retractions):
    from src import updater

    runner, notes, _titles, installs = _runner_with_scheduler()
    monkeypatch.setattr("src.app.updater.IS_FROZEN", True)
    monkeypatch.setattr("src.app.is_auto_update_enabled", lambda: True)
    info = {"retractedDaemonVersions": ["0.0.1", constants.APP_VERSION]}

    runner._refresh_retractions(info)
    runner._refresh_retractions(info)  # already known: no second toast, no second check

    assert updater.is_current_version_retracted()
    assert len(notes) == 1 and f"v{constants.APP_VERSION}" in notes[0] and "retirée" in notes[0]
    assert installs == [True]
    # Retractions never hold uploads: that is MIN_DAEMON_VERSION's job.
    assert not runner.scheduler.outdated


def test_with_auto_update_off_the_rollback_is_only_offered(monkeypatch, _no_retractions):
    runner, notes, _titles, installs = _runner_with_scheduler()
    monkeypatch.setattr("src.app.updater.IS_FROZEN", True)
    monkeypatch.setattr("src.app.is_auto_update_enabled", lambda: False)

    runner._refresh_retractions({"retractedDaemonVersions": [f"v{constants.APP_VERSION}"]})

    assert installs == [False]
    assert "Ouvrez les paramètres" in notes[0]


def test_another_retracted_version_or_an_api_without_the_field_triggers_nothing(monkeypatch, _no_retractions):
    from src import updater

    runner, notes, _titles, installs = _runner_with_scheduler()
    monkeypatch.setattr("src.app.updater.IS_FROZEN", True)
    monkeypatch.setattr("src.app.is_auto_update_enabled", lambda: True)

    runner._refresh_retractions({"retractedDaemonVersions": ["0.0.1"]})
    assert updater.retracted_versions() == frozenset({"0.0.1"})
    assert not updater.is_current_version_retracted()

    updater.set_retracted_versions([constants.APP_VERSION])
    runner._refresh_retractions({})  # older API: unknown, keep what we knew
    assert updater.is_current_version_retracted()

    runner._refresh_retractions({"retractedDaemonVersions": []})  # the retraction was cancelled
    assert not updater.is_current_version_retracted()
    assert notes == [] and installs == []
