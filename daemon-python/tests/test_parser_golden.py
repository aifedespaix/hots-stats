"""Parses real replays (tests/fixtures/replays/) and compares against committed snapshots.

Unlike test_parser.py (synthetic decoded events), this runs the whole pipeline -- MPQ archive,
heroprotocol decoding, `build_payload` -- on files the game actually wrote. A diff here means
the parser's output changed: if that's intended, regenerate (see tests/golden_replays.py) and
check whether it warrants a PARSER_VERSION / MIN_PARSER_VERSION bump (CLAUDE.md).
"""

import json

import pytest

from src.parser import ReplaySkipped
from tests import golden_replays as golden

NAMES = golden.fixture_names()


def test_fixture_set_covers_the_expected_cases():
    assert set(NAMES) == set(golden.FIXTURE_MAPS)
    for name in NAMES:
        assert golden.snapshot_path(name).is_file(), f"missing snapshot for {name}, run with --update-golden"


@pytest.fixture(scope="module")
def update_golden(request) -> bool:
    if request.config.getoption("--update-golden"):
        golden.regenerate()
        return True
    return False


@pytest.mark.parametrize("name", NAMES)
def test_parsed_replay_matches_snapshot(name, update_golden):
    expected = json.loads(golden.snapshot_path(name).read_text(encoding="utf-8"))
    assert golden.expected_for(name) == expected


def test_sandbox_game_with_ai_players_is_skipped():
    with pytest.raises(ReplaySkipped):
        golden.parse("sandbox-ai")


@pytest.mark.parametrize("name", sorted(golden.FULL_PAYLOAD_FIXTURES))
def test_full_payload_matches_snapshot(name, update_golden):
    """The full payload is also the sample the TS side validates against the Zod schema, so it
    must not drift from what the parser actually produces."""
    expected = json.loads(golden.payload_path(name).read_text(encoding="utf-8"))
    assert golden.normalize(golden.parse(name)) == golden.normalize(expected)


@pytest.mark.parametrize("name", [n for n in NAMES if n != "sandbox-ai"])
def test_spatial_block_is_built_with_the_fake_calibration(name, update_golden):
    snapshot = json.loads(golden.snapshot_path(name).read_text(encoding="utf-8"))
    assert snapshot["spatial"] is not None
    assert snapshot["spatial"]["presencePlayers"] == 10
    assert len(snapshot["players"]) == 10
