"""scripts/release_notes.py: the release notes build-daemon.yml publishes with every daemon release."""

import importlib.util
import subprocess
from pathlib import Path

import pytest

from src import constants
from src._protocol_versions import KNOWN_PROTOCOL_BUILDS

_SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "release_notes.py"
_spec = importlib.util.spec_from_file_location("release_notes", _SCRIPT)
notes = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(notes)


def _real_notes(commits=None) -> str:
    return notes.release_notes(
        "1.0.99",
        notes.CONSTANTS.read_text(encoding="utf-8"),
        notes.PROTOCOL_VERSIONS.read_text(encoding="utf-8"),
        commits,
    )


def test_notes_carry_the_current_parser_version_and_its_changelog_entry():
    text = _real_notes()
    assert text.startswith("## HotS Analytics Daemon v1.0.99\n")
    assert f"**PARSER_VERSION {constants.PARSER_VERSION}**" in text
    assert constants.HEROPROTOCOL_VERSION in text
    assert f"build {max(KNOWN_PROTOCOL_BUILDS)}" in text


def test_parser_1_21_notes_mention_protocol_build_in_full():
    """1.21's entry is what the release that ships it must announce -- in full: its continuation
    lines start with "# (" and must not be mistaken for the next "(YYYY-MM, ...)" entry."""
    entry = notes.parser_changelog_entry(notes.CONSTANTS.read_text(encoding="utf-8"), "1.21")
    assert entry.startswith("adds `protocolBuild` to the payload")
    assert "(`_resolve_protocol`)" in entry
    assert entry.endswith("only overwrites on a newer version).")
    if constants.PARSER_VERSION == "1.21":
        assert "protocolBuild" in _real_notes()


def test_entry_stops_at_the_next_entry_and_errors_when_missing():
    source = '# 1.1: first\n#   continued (see x)\n# (2026-01, no bump) aside\n# 1.2: second\nPARSER_VERSION = "1.2"\n'
    assert notes.parser_changelog_entry(source, "1.1") == "first continued (see x)"
    assert notes.parser_changelog_entry(source, "1.2") == "second"
    with pytest.raises(ValueError):
        notes.parser_changelog_entry(source, "1.3")


def test_commits_section_lists_daemon_commits_without_release_bumps(monkeypatch):
    log = "feat: a\nchore(daemon): release v1.0.71\nfix: b\n"
    monkeypatch.setattr(subprocess, "run", lambda *a, **k: subprocess.CompletedProcess(a, 0, stdout=log))
    commits = notes.daemon_commits("v1.0.71")
    assert commits == ["feat: a", "fix: b"]
    assert _real_notes(commits).endswith("### Changes\n\n- feat: a\n- fix: b\n")


def test_main_writes_the_file(tmp_path):
    out = tmp_path / "notes.md"
    assert notes.main(["--version", "1.2.3", "--output", str(out)]) == 0
    assert out.read_text(encoding="utf-8").startswith("## HotS Analytics Daemon v1.2.3")
