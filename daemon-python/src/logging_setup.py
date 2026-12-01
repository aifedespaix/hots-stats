"""Process-wide logging: stderr (when there is one) plus a rotating file in the data folder.

The shipped exe is built with `--windows-console-mode=attach`: launched from the tray / at
Windows startup it has no console, so stderr output goes nowhere. Without a file handler the
only persistent traces were `update.log` and `live-draft.log`, i.e. nothing about syncing.
`daemon.log` lives next to them (`%APPDATA%\\hots-analytics\\`), which is the folder the
settings window's "Ouvrir le dossier de données" button opens.
"""

from __future__ import annotations

import logging
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path

from .config import config_file_path

LOG_FORMAT = "%(asctime)s %(levelname)s [%(threadName)s] %(name)s: %(message)s"
DAEMON_LOG_NAME = "daemon.log"
# `--resync` gets its own file: it can run while the tray daemon is up, and two processes
# rotating the same file on Windows fail (the other one holds it open).
RESYNC_LOG_NAME = "resync.log"
LOG_MAX_BYTES = 2 * 1024 * 1024
LOG_BACKUP_COUNT = 4  # daemon.log + daemon.log.1..4 = 5 files x 2 MB at most

_MARKER = "_hots_analytics_handler"


def log_dir() -> Path:
    """`%APPDATA%\\hots-analytics\\` -- same folder as `config.json` and `update.log`."""
    return config_file_path().parent


def daemon_log_file_path(name: str = DAEMON_LOG_NAME) -> Path:
    return log_dir() / name


def configure_logging(
    *, log_name: str = DAEMON_LOG_NAME, directory: Path | None = None, level: int = logging.INFO
) -> Path | None:
    """Installs the stderr + rotating-file handlers on the root logger (idempotent: handlers
    installed by an earlier call are replaced). Returns the log file path, or None if the file
    couldn't be opened -- logging to a file is best-effort and must never stop the daemon."""
    root = logging.getLogger()
    root.setLevel(level)
    for handler in list(root.handlers):
        if getattr(handler, _MARKER, False):
            root.removeHandler(handler)
            handler.close()

    formatter = logging.Formatter(LOG_FORMAT)
    if sys.stderr is not None:  # None for a windowed exe started without a console
        stream = logging.StreamHandler(sys.stderr)
        stream.setFormatter(formatter)
        setattr(stream, _MARKER, True)
        root.addHandler(stream)

    path = (directory if directory is not None else log_dir()) / log_name
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        file_handler = RotatingFileHandler(
            path, maxBytes=LOG_MAX_BYTES, backupCount=LOG_BACKUP_COUNT, encoding="utf-8", delay=True
        )
    except OSError:
        logging.getLogger(__name__).warning("Could not open the log file at %s", path, exc_info=True)
        return None
    file_handler.setFormatter(formatter)
    setattr(file_handler, _MARKER, True)
    root.addHandler(file_handler)
    return path
