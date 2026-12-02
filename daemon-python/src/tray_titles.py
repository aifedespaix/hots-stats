"""Tray icon hover texts, kept apart from tray.py (which needs pystray, i.e. a display) so app.py's
headless-tested runner can name them."""

DEFAULT_TRAY_TITLE = "HotS Analytics - synchronisation active"
# While the API refuses this daemon's version (app.py's `_on_daemon_outdated`).
OUTDATED_TRAY_TITLE = "HotS Analytics - mise à jour requise"
