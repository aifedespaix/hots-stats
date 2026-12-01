"""Parses real replays (tests/fixtures/replays/) and compares against committed snapshots.

Unlike test_parser.py (synthetic decoded events), this runs the whole pipeline -- MPQ archive,
heroprotocol decoding, `build_payload` -- on files the game actually wrote. A diff here means
the parser's output changed: if that's intended, regenerate (see tests/golden_replays.py) and
check whether it warrants a PARSER_VERSION / MIN_PARSER_VERSION bump (CLAUDE.md).
"""

import json

import pytest

from src._protocol_versions import KNOWN_PROTOCOL_BUILDS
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


# -- protocol fallback guard ---------------------------------------------------------------
# A replay whose build `heroprotocol` doesn't know yet is decoded with the newest known protocol
# (`parser._build_protocol`). Harmless as long as Blizzard didn't change the wire format, and
# nothing else would notice if they did: these tests fail instead of letting it ship garbage.

PLAYED_FIXTURES = [n for n in NAMES if n != "sandbox-ai"]


def test_fixtures_exercise_the_real_protocol_fallback():
    """At least one fixture is from a build newer than every bundled decoder, i.e. parsed by the
    fallback in production today. Expected to fail once a `heroprotocol` bump covers every
    fixture build: add a fixture from a newer build then (debug/ has candidates), or drop this
    test if no newer build exists -- `forced_protocol_fallback` keeps the path tested anyway."""
    newest_known = max(KNOWN_PROTOCOL_BUILDS)
    builds = {json.loads(golden.snapshot_path(n).read_text(encoding="utf-8"))["m_baseBuild"] for n in PLAYED_FIXTURES}
    assert any(build > newest_known for build in builds), (builds, newest_known)


@pytest.mark.parametrize("name", PLAYED_FIXTURES)
def test_parsed_replay_is_coherent(name):
    assert golden.coherence_issues(golden.parse(name)) == []


@pytest.mark.parametrize("name", PLAYED_FIXTURES)
def test_forced_fallback_to_an_older_protocol_stays_coherent_and_identical(name):
    """Decodes the fixture with the newest protocol strictly *older* than its build -- what the
    daemon does for a build released after the bundled `heroprotocol`. The result must be
    coherent, and identical to the snapshot (which today is itself a fallback decode)."""
    snapshot = json.loads(golden.snapshot_path(name).read_text(encoding="utf-8"))
    with golden.forced_protocol_fallback(snapshot["m_baseBuild"]) as fallback_build:
        assert fallback_build < snapshot["m_baseBuild"]
        payload = golden.parse(name)
    assert golden.coherence_issues(payload) == []
    assert golden.compact_snapshot(payload) == snapshot


def _bad(payload, **changes):
    payload = json.loads(json.dumps(payload))
    for player in payload["players"]:
        player.update(changes)
    return payload


@pytest.mark.parametrize(
    ("mutate", "issue"),
    [
        (lambda p: _bad(p, heroDamage=0), "heroDamage=0 for every player"),
        (lambda p: _bad(p, heroId=None), "no hero for"),
        (lambda p: {**p, "durationSeconds": 0}, "durationSeconds=0"),
        (lambda p: _bad(p, winner=False), "not exactly one winning team of 5"),
        (lambda p: _bad(p, team=0), "teams="),
        (lambda p: {**p, "players": p["players"][:7]}, "7 players"),
        (lambda p: {**p, "timeline": {"deaths": [], "levels": []}}, "empty timeline"),
    ],
)
def test_coherence_check_flags_garbage_decodes(mutate, issue):
    """The guard above is only worth something if it actually trips on a broken decode."""
    good = golden.normalize(golden.parse("standard-battlefield-of-eternity"))
    assert golden.coherence_issues(good) == []
    issues = golden.coherence_issues(mutate(good))
    assert any(i.startswith(issue) for i in issues), issues
