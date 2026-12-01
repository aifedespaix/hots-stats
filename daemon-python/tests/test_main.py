"""`main()`'s argument handling around the one-time Velopack migration shim.

The shim downloads and launches a real installer, so it must only ever run
on the normal tray-launch path -- never as a side effect of `--help` or
`--resync`. It used to be checked before `argparse` ran at all, which made
both of those silently perform a migration instead of their actual job (and
would have turned CI's `hots-analytics-daemon.exe --help` smoke test into a
live installer launch on the runner).
"""

import logging
import sys
import threading
from unittest.mock import MagicMock

import pytest

from src import main as main_module


@pytest.fixture(autouse=True)
def _isolated_logging(monkeypatch, tmp_path):
    """`main()` installs root log handlers (stderr + daemon.log in %APPDATA%): point %APPDATA%
    at a temp dir and put the root logger back as it was afterwards."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    monkeypatch.setattr(sys, "excepthook", sys.excepthook)  # main() installs its own hooks
    monkeypatch.setattr(threading, "excepthook", threading.excepthook)
    root = logging.getLogger()
    saved_handlers, saved_level = list(root.handlers), root.level
    yield
    for handler in list(root.handlers):
        if handler not in saved_handlers:
            root.removeHandler(handler)
            handler.close()
    root.setLevel(saved_level)


@pytest.fixture(autouse=True)
def _legacy_install(monkeypatch):
    """Pretend every run is a legacy (pre-Velopack) install, so the ordering
    is what's under test rather than the predicate."""
    monkeypatch.setattr(main_module.updater, "is_running_from_legacy_install", lambda: True)
    migrate = MagicMock()
    monkeypatch.setattr(main_module.updater, "migrate_to_velopack_install", migrate)
    return migrate


def test_help_does_not_trigger_a_migration(_legacy_install, capsys):
    with pytest.raises(SystemExit) as exit_info:
        main_module.main(["--help"])

    assert exit_info.value.code == 0
    assert "--resync" in capsys.readouterr().out
    _legacy_install.assert_not_called()


def test_resync_does_not_trigger_a_migration(_legacy_install, monkeypatch, tmp_path):
    """`--resync` must do its own job. Config loading is left to fail here
    (no config in a temp `%APPDATA%`), which is enough to prove control
    reached the resync branch rather than the migration."""
    monkeypatch.setenv("APPDATA", str(tmp_path / "AppData"))
    monkeypatch.delenv("HOTS_API_BASE_URL", raising=False)
    monkeypatch.delenv("HOTS_ACCESS_TOKEN", raising=False)

    assert main_module.main(["--resync", str(tmp_path / "replays")]) == 1
    _legacy_install.assert_not_called()


def test_tray_launch_migrates_and_exits_without_starting_the_app(_legacy_install, monkeypatch):
    """The one path the shim is for: no flags. It must migrate and return
    without also starting the tray/sync from the legacy location."""
    run_app = MagicMock(return_value=0)
    monkeypatch.setattr("src.app.run_app", run_app)

    assert main_module.main([]) == 0
    _legacy_install.assert_called_once()
    run_app.assert_not_called()


def test_tray_launch_writes_a_persistent_log_file(_legacy_install, tmp_path):
    """The windowed exe has no console: without a file handler nothing about syncing was ever
    persisted. The log goes next to update.log, in the folder the settings window opens."""
    main_module.main([])
    log_file = tmp_path / "AppData" / "hots-analytics" / "daemon.log"
    for handler in logging.getLogger().handlers:
        handler.flush()
    assert "starting, log file" in log_file.read_text(encoding="utf-8")
