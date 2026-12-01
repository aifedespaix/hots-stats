import logging
from logging.handlers import RotatingFileHandler

import pytest

from src import logging_setup


@pytest.fixture
def root_logger():
    root = logging.getLogger()
    saved_handlers, saved_level = list(root.handlers), root.level
    yield root
    for handler in list(root.handlers):
        if handler not in saved_handlers:
            root.removeHandler(handler)
            handler.close()
    root.setLevel(saved_level)


def _ours(root: logging.Logger) -> list[logging.Handler]:
    return [h for h in root.handlers if getattr(h, logging_setup._MARKER, False)]


def test_log_file_goes_next_to_config_and_update_log(monkeypatch, tmp_path):
    monkeypatch.setenv("APPDATA", str(tmp_path))
    from src import updater

    assert logging_setup.daemon_log_file_path().parent == updater.update_log_file_path().parent
    assert logging_setup.daemon_log_file_path() == tmp_path / "hots-analytics" / "daemon.log"


def test_configure_logging_writes_to_a_rotating_file(root_logger, tmp_path):
    path = logging_setup.configure_logging(directory=tmp_path / "data")

    logging.getLogger("src.test").info("hello from the daemon")
    for handler in root_logger.handlers:
        handler.flush()

    assert path == tmp_path / "data" / "daemon.log"
    assert "hello from the daemon" in path.read_text(encoding="utf-8")
    file_handlers = [h for h in _ours(root_logger) if isinstance(h, RotatingFileHandler)]
    assert len(file_handlers) == 1
    assert file_handlers[0].maxBytes == 2 * 1024 * 1024
    assert file_handlers[0].backupCount == 4


def test_configure_logging_rotates(root_logger, tmp_path, monkeypatch):
    monkeypatch.setattr(logging_setup, "LOG_MAX_BYTES", 2000)
    path = logging_setup.configure_logging(directory=tmp_path)
    log = logging.getLogger("src.test")
    for i in range(400):
        log.info("line %d %s", i, "x" * 50)
    for handler in root_logger.handlers:
        handler.flush()
    rotated = sorted(p.name for p in tmp_path.iterdir())
    assert rotated == ["daemon.log", "daemon.log.1", "daemon.log.2", "daemon.log.3", "daemon.log.4"]
    assert path.stat().st_size <= 2000


def test_configure_logging_is_idempotent(root_logger, tmp_path):
    logging_setup.configure_logging(directory=tmp_path)
    logging_setup.configure_logging(directory=tmp_path)
    assert len(_ours(root_logger)) == 2  # one stderr + one file, not doubled


def test_configure_logging_survives_an_unwritable_folder(root_logger, tmp_path):
    blocker = tmp_path / "not-a-dir"
    blocker.write_text("")
    assert logging_setup.configure_logging(directory=blocker / "sub") is None
    assert len(_ours(root_logger)) == 1  # stderr still works


def test_no_stderr_handler_without_a_console(root_logger, tmp_path, monkeypatch):
    monkeypatch.setattr(logging_setup.sys, "stderr", None)
    logging_setup.configure_logging(directory=tmp_path)
    assert [type(h) for h in _ours(root_logger)] == [RotatingFileHandler]
