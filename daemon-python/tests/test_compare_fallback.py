"""scripts/compare_fallback.py on the real fixtures (tests/fixtures/replays/)."""

import importlib.util
import json
from pathlib import Path

import pytest

from src import parser
from tests import golden_replays as golden

_SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "compare_fallback.py"
_spec = importlib.util.spec_from_file_location("compare_fallback", _SCRIPT)
compare_fallback = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(compare_fallback)

PLAYED = [n for n in golden.fixture_names() if n != "sandbox-ai"]


def _base_build(name: str) -> int:
    return json.loads(golden.snapshot_path(name).read_text(encoding="utf-8"))["m_baseBuild"]


@pytest.fixture
def exact_decoder_for(monkeypatch):
    """Makes `heroprotocol` look like it bundles an exact decoder for `build` (the newest real one,
    registered under `build`), as after the upgrade that adds it. Decoding a fixture then goes the
    exact path (`protocolBuild == baseBuild`, no coherence check), and
    `forced_protocol_fallback(build)` picks the newest real decoder -- the same module."""

    def _install(build: int) -> None:
        newest_real = max(parser.KNOWN_PROTOCOL_BUILDS)
        real_module = parser._protocol_module
        monkeypatch.setattr(parser, "KNOWN_PROTOCOL_BUILDS", (*parser.KNOWN_PROTOCOL_BUILDS, build))
        monkeypatch.setattr(
            parser, "_protocol_module", lambda b: real_module(newest_real if b == build else b)
        )

    return _install


@pytest.mark.parametrize("name", PLAYED)
def test_real_fixture_with_the_installed_heroprotocol(name, capsys):
    """Today every fixture build is newer than the bundled decoders: nothing to compare, exit 2,
    and the build is named. Once an upgrade covers the build, the exact decode is compared."""
    build = _base_build(name)
    status = compare_fallback.main([str(golden.replay_path(name))])
    out = capsys.readouterr().out
    assert f"baseBuild {build}" in out
    if build > max(parser.KNOWN_PROTOCOL_BUILDS):
        assert status == compare_fallback.UNCOMPARABLE
        assert "no exact decoder bundled" in out
    else:
        assert status in (compare_fallback.SAME, compare_fallback.DIFF)


@pytest.mark.parametrize("name", PLAYED)
def test_identical_decodes_exit_zero(name, exact_decoder_for, capsys):
    build = _base_build(name)
    exact_decoder_for(build)
    fallback_build = max(b for b in parser.KNOWN_PROTOCOL_BUILDS if b < build)

    assert compare_fallback.main([str(golden.replay_path(name))]) == compare_fallback.SAME
    assert f"baseBuild {build}: exact {build} vs fallback {fallback_build}: identical" in capsys.readouterr().out


def test_differing_fields_are_listed_and_exit_nonzero(exact_decoder_for, monkeypatch, capsys):
    name = "braxis-holdout"
    exact_decoder_for(_base_build(name))
    real_decode = compare_fallback._decode
    calls = []

    def _decode(path):
        payload = real_decode(path)
        calls.append(path)
        if len(calls) == 2:  # the fallback decode: corrupt one player's stats, and the duration
            payload["players"][3]["heroDamage"] += 1
            payload["players"][3]["deaths"] += 2
            payload["durationSeconds"] += 5
        return payload

    monkeypatch.setattr(compare_fallback, "_decode", _decode)
    status = compare_fallback.main([str(golden.replay_path(name)), str(golden.replay_path("aram-industrial-district"))])

    out = capsys.readouterr().out
    assert status == compare_fallback.DIFF
    assert "2 field(s) differ" in out
    assert "durationSeconds: " in out
    player_line = next(line for line in out.splitlines() if line.strip().startswith("players[3]"))
    assert "deaths:" in player_line and "heroDamage:" in player_line and "kills" not in player_line
    # A diff anywhere wins over an uncomparable replay elsewhere (97650 is now older than the
    # newest "bundled" decoder but has none of its own: production refuses it too).
    assert "nothing to compare" in out


def test_refused_fallback_decode_is_a_diff(exact_decoder_for, monkeypatch, capsys):
    """The exact decode skips the coherence check; the fallback one runs it and is refused."""
    name = "standard-battlefield-of-eternity"
    exact_decoder_for(_base_build(name))
    real_build_payload = parser.build_payload

    def _zero_damage(**kwargs):
        payload = real_build_payload(**kwargs)
        for player in payload["players"]:
            player["heroDamage"] = 0
        return payload

    monkeypatch.setattr(parser, "build_payload", _zero_damage)
    assert compare_fallback.main([str(golden.replay_path(name))]) == compare_fallback.DIFF
    assert "fallback decode refused" in capsys.readouterr().out


def test_skipped_replay_is_uncomparable(capsys):
    assert compare_fallback.main([str(golden.replay_path("sandbox-ai"))]) == compare_fallback.UNCOMPARABLE
    assert "exact decode failed" in capsys.readouterr().out


def test_snapshot_diff_reports_player_count_changes_as_a_whole():
    lines = compare_fallback.snapshot_diff({"players": [{"a": 1}]}, {"players": [{"a": 1}, {"a": 2}]})
    assert lines == ["players: [{'a': 1}] -> [{'a': 1}, {'a': 2}]"]
