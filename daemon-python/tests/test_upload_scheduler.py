import threading
from pathlib import Path

from src.ingestion import IngestOutcome
from src.upload_scheduler import MODE_AUTO, MODE_PAUSED, UploadScheduler


def _p(name: str) -> Path:
    return Path(f"C:/r/{name}.StormReplay")


class Harness:
    def __init__(self, **kwargs) -> None:
        self.ingested: list[Path] = []
        self.waits: list[float] = []
        self.outcomes: dict[Path, IngestOutcome] = {}
        self.game = False
        self.auth_blocked = 0
        self.idle = 0

        def ingest(path: Path, _toon: str | None) -> IngestOutcome:
            self.ingested.append(path)
            return self.outcomes.get(path, IngestOutcome("uploaded"))

        defaults = dict(
            stop_event=threading.Event(),
            is_game_running=lambda: self.game,
            on_idle=lambda: setattr(self, "idle", self.idle + 1),
            on_auth_blocked=lambda: setattr(self, "auth_blocked", self.auth_blocked + 1),
            wait=self.waits.append,
            poll_seconds=0,
        )
        defaults.update(kwargs)
        self.scheduler = UploadScheduler(ingest, **defaults)

    def drain(self, limit: int = 50) -> None:
        for _ in range(limit):
            if not self.scheduler.step():
                return


def test_new_replays_go_before_the_backlog():
    h = Harness()
    h.scheduler.enqueue_backlog([(_p("old1"), None), (_p("old2"), None)])
    h.scheduler.enqueue_new(_p("fresh"), None)
    h.drain()
    assert [p.stem.split(".")[0] for p in h.ingested] == ["fresh", "old1", "old2"]


def test_backlog_files_are_followed_by_a_pause_but_new_ones_are_not():
    h = Harness(backlog_pause=1.0)
    h.scheduler.enqueue_new(_p("fresh"), None)
    h.scheduler.enqueue_backlog([(_p("old"), None)])
    h.drain()
    assert h.waits == [1.0]


def test_backlog_pause_is_skipped_after_a_cheap_skip_but_not_after_an_upload():
    h = Harness(backlog_pause=1.0)
    h.outcomes[_p("synced")] = IngestOutcome("skipped", "already synced")
    h.outcomes[_p("budget")] = IngestOutcome("skipped", "parse retry budget exhausted")
    h.scheduler.enqueue_backlog([(_p("synced"), None), (_p("budget"), None), (_p("up"), None)])
    h.drain()
    assert h.waits == [1.0]  # only the upload


def test_backlog_pause_still_applies_after_an_ai_player_skip():
    h = Harness(backlog_pause=1.0)
    h.outcomes[_p("ai")] = IngestOutcome("skipped", "ai", skip_reason="ai_player")
    h.scheduler.enqueue_backlog([(_p("ai"), None)])
    h.drain()
    assert h.waits == [1.0]


def test_backlog_waits_while_the_game_runs_but_new_replays_still_upload():
    h = Harness()
    h.game = True
    h.scheduler.enqueue_backlog([(_p("old"), None)])
    h.scheduler.enqueue_new(_p("fresh"), None)
    h.drain()
    assert [p.stem.split(".")[0] for p in h.ingested] == ["fresh"]
    assert h.scheduler.snapshot().blocked == "game"
    h.game = False
    h.drain()
    assert [p.stem.split(".")[0] for p in h.ingested] == ["fresh", "old"]


def test_paused_mode_blocks_the_backlog_even_without_the_game():
    h = Harness()
    h.scheduler.set_mode(MODE_PAUSED)
    h.scheduler.enqueue_backlog([(_p("old"), None)])
    h.drain()
    assert h.ingested == []
    assert h.scheduler.snapshot().blocked == "paused"
    h.scheduler.set_mode(MODE_AUTO)
    h.drain()
    assert len(h.ingested) == 1


def test_sync_during_game_setting_overrides_the_game_check():
    h = Harness(sync_during_game=lambda: True)
    h.game = True
    h.scheduler.enqueue_backlog([(_p("old"), None)])
    h.drain()
    assert len(h.ingested) == 1


def test_backlog_gate_blocks_the_backlog_only():
    h = Harness(backlog_gate=lambda: False)
    h.scheduler.enqueue_backlog([(_p("old"), None)])
    h.scheduler.enqueue_new(_p("fresh"), None)
    h.drain()
    assert [p.stem.split(".")[0] for p in h.ingested] == ["fresh"]
    assert h.scheduler.snapshot().blocked == "dependency"


def test_auth_error_stops_everything_and_notifies_once():
    h = Harness()
    h.outcomes[_p("a")] = IngestOutcome("error", "token rejected", error_kind="auth")
    h.scheduler.enqueue_backlog([(_p("a"), None), (_p("b"), None), (_p("c"), None)])
    h.drain()
    assert len(h.ingested) == 1
    assert h.auth_blocked == 1
    assert h.scheduler.snapshot().blocked == "auth"
    h.scheduler.enqueue_new(_p("d"), None)
    h.drain()
    assert len(h.ingested) == 1


def test_server_errors_back_off_exponentially_up_to_the_cap():
    h = Harness(backoff_base=2.0, backoff_max=30.0)
    h.outcomes[_p("flaky")] = IngestOutcome("error", "502", error_kind="server")
    h.scheduler.enqueue_new(_p("flaky"), None)
    for _ in range(6):
        assert h.scheduler.step() is True
    assert h.waits == [2.0, 4.0, 8.0, 16.0, 30.0, 30.0]


def test_a_file_is_never_dropped_while_the_api_is_down():
    """Regression: after `max_requeues=2` server errors a file used to leave the in-memory
    queue, so an hour-long API outage meant those replays only synced at the next restart."""
    h = Harness(backoff_base=2.0, backoff_max=300.0)
    down = IngestOutcome("error", "Failed to reach the ingestion API", error_kind="server")
    h.outcomes[_p("new")] = down
    h.outcomes[_p("old")] = down
    h.scheduler.enqueue_new(_p("new"), None)
    h.scheduler.enqueue_backlog([(_p("old"), None)])
    for _ in range(40):  # ~3h of outage at the 300 s cap
        h.scheduler.step()
    assert h.scheduler.snapshot().live == {str(_p("new")): "pending", str(_p("old")): "pending"}
    # Each failed attempt was followed by a backoff wait: no busy loop while the API is down.
    assert len(h.waits) == len(h.ingested) >= 40
    assert max(h.waits) == 300.0
    # The API comes back: both files go through, and the queue empties.
    h.outcomes.clear()
    h.drain()
    assert h.scheduler.snapshot().live == {}
    assert h.ingested[-2:] in ([_p("new"), _p("old")], [_p("old"), _p("new")])


def test_a_failing_file_goes_to_the_back_of_its_queue():
    h = Harness(backoff_base=1.0)
    h.outcomes[_p("a")] = IngestOutcome("error", "503", error_kind="server")
    h.scheduler.enqueue_new(_p("a"), None)
    h.scheduler.enqueue_new(_p("b"), None)
    h.scheduler.step()  # a fails -> requeued behind b
    h.outcomes.clear()
    h.drain()
    assert [p.stem.split(".")[0] for p in h.ingested] == ["a", "b", "a"]


def test_a_requeued_file_shows_as_pending_during_the_backoff():
    seen_during_wait: list[dict[str, str]] = []
    h = Harness()
    h.scheduler._wait = lambda _s: seen_during_wait.append(h.scheduler.snapshot().live)
    h.outcomes[_p("a")] = IngestOutcome("error", "503", error_kind="server")
    h.scheduler.enqueue_new(_p("a"), None)
    h.scheduler.step()
    assert seen_during_wait == [{str(_p("a")): "pending"}]


def test_a_success_resets_the_backoff():
    h = Harness(backoff_base=2.0)
    h.outcomes[_p("flaky")] = IngestOutcome("error", "502", error_kind="server")
    h.scheduler.enqueue_new(_p("flaky"), None)
    h.scheduler.step()
    h.outcomes.pop(_p("flaky"))
    h.drain()
    h.outcomes[_p("later")] = IngestOutcome("error", "502", error_kind="server")
    h.scheduler.enqueue_new(_p("later"), None)
    h.scheduler.step()
    assert h.waits[-1] == 2.0


def test_snapshot_reports_queued_files_as_pending_and_clears_them_when_done():
    h = Harness()
    h.scheduler.enqueue_backlog([(_p("old"), None)])
    assert h.scheduler.snapshot().live == {str(_p("old")): "pending"}
    h.drain()
    assert h.scheduler.snapshot().live == {}


def test_idle_ticks_call_on_idle():
    h = Harness()
    assert h.scheduler.step() is False
    assert h.idle == 1


# -- a payload the server keeps rejecting (5xx while healthy) vs an unreachable API --------------

REJECTED = IngestOutcome("error", "Server error 500 on this replay", error_kind="rejected")
DOWN = IngestOutcome("error", "Failed to reach the ingestion API", error_kind="server")


def test_a_payload_rejected_by_a_healthy_api_leaves_the_queue_after_max_rejections():
    h = Harness(max_rejections=3)
    h.outcomes[_p("buggy")] = REJECTED
    h.scheduler.enqueue_new(_p("buggy"), None)
    h.drain()
    assert h.ingested == [_p("buggy")] * 3
    assert h.scheduler.snapshot().live == {}  # gone from memory; SyncState keeps status='error'
    assert h.scheduler.step() is False


def test_a_rejected_payload_does_not_hold_back_the_rest_of_the_queue():
    h = Harness(max_rejections=2, backoff_base=2.0)
    h.outcomes[_p("buggy")] = REJECTED
    h.scheduler.enqueue_new(_p("buggy"), None)
    h.scheduler.enqueue_new(_p("fine"), None)
    h.drain()
    assert [p.stem.split(".")[0] for p in h.ingested] == ["buggy", "fine", "buggy"]
    # Only short per-file pauses, never the outage backoff.
    assert h.waits == [2.0]


def test_rejections_do_not_grow_the_outage_backoff():
    h = Harness(backoff_base=2.0)
    h.outcomes[_p("down")] = DOWN
    h.scheduler.enqueue_new(_p("down"), None)
    h.scheduler.step()
    h.scheduler.step()
    assert h.waits == [2.0, 4.0]
    # The API answers again (healthy, rejecting one payload): the outage backoff resets.
    h.outcomes[_p("down")] = REJECTED
    h.scheduler.step()
    h.outcomes[_p("down")] = DOWN
    h.scheduler.step()
    assert h.waits[-1] == 2.0


def test_an_unreachable_api_never_counts_as_a_rejection():
    """Outage attempts and rejections are counted separately: a file that failed 40 times
    because the API was down still gets its full `max_rejections` once the API is back."""
    h = Harness(max_rejections=2, backoff_max=300.0)
    h.outcomes[_p("f")] = DOWN
    h.scheduler.enqueue_new(_p("f"), None)
    for _ in range(40):
        h.scheduler.step()
    assert h.scheduler.snapshot().live == {str(_p("f")): "pending"}
    h.outcomes[_p("f")] = REJECTED
    h.scheduler.step()
    assert h.scheduler.snapshot().live == {str(_p("f")): "pending"}
    h.scheduler.step()
    assert h.scheduler.snapshot().live == {}


def test_a_backlog_file_rejected_goes_back_to_the_backlog_then_leaves():
    h = Harness(max_rejections=2)
    h.outcomes[_p("old")] = REJECTED
    h.scheduler.enqueue_backlog([(_p("old"), None)])
    h.scheduler.step()
    assert h.scheduler.snapshot().live == {str(_p("old")): "pending"}
    assert len(h.scheduler._backlog) == 1 and not h.scheduler._new
    h.drain()
    assert h.scheduler.snapshot().live == {}


def test_a_426_holds_every_upload_keeps_the_file_first_and_notifies_once():
    notified: list[str | None] = []
    h = Harness(on_outdated=notified.append)
    h.outcomes[_p("new1")] = IngestOutcome("error", "refused", error_kind="outdated", min_daemon_version="1.0.90")
    h.scheduler.enqueue_new(_p("new1"), None)
    h.scheduler.enqueue_new(_p("new2"), None)
    h.scheduler.enqueue_backlog([(_p("old"), None)])
    h.drain()

    assert h.ingested == [_p("new1")]  # nothing else was even tried
    assert notified == ["1.0.90"]
    snapshot = h.scheduler.snapshot()
    assert snapshot.blocked == "outdated"
    assert snapshot.required_daemon_version == "1.0.90"
    assert snapshot.live[str(_p("new1"))] == "pending"
    assert h.waits == []  # no backoff either: nothing to wait for but the update

    # A later 426 (or the periodic /ingest/version check) doesn't notify again.
    assert h.scheduler.set_outdated("1.0.90") is False


def test_lifting_the_outdated_hold_resumes_with_the_refused_file_first_and_no_attempt_spent():
    h = Harness()
    h.outcomes[_p("a")] = IngestOutcome("error", "refused", error_kind="outdated")
    h.scheduler.enqueue_new(_p("a"), None)
    h.scheduler.enqueue_new(_p("b"), None)
    h.drain()
    assert h.scheduler.outdated

    del h.outcomes[_p("a")]
    h.scheduler.set_outdated(None, blocked=False)
    h.drain()
    assert h.ingested == [_p("a"), _p("a"), _p("b")]
    assert h.scheduler.snapshot().blocked is None
    assert h.scheduler.snapshot().required_daemon_version is None


def test_the_outdated_hold_can_be_set_before_any_upload():
    notified: list[str | None] = []
    h = Harness(on_outdated=notified.append)
    assert h.scheduler.set_outdated("2.0.0") is True
    h.scheduler.enqueue_new(_p("fresh"), None)
    h.drain()
    assert h.ingested == []
    assert notified == []  # the caller that set it does the notifying (app.py)
