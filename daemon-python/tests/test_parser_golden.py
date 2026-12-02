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


# -- the same guard, in production -----------------------------------------------------------
# `parser.parse_replay` runs `coherence_issues` on every fallback decode and refuses to return an
# incoherent payload (ReplayIncoherentDecodeError), so it is never uploaded as a real game.


def _corrupting(real_build_payload, **changes):
    def _build_payload(**kwargs):
        return _bad(real_build_payload(**kwargs), **changes)

    return _build_payload


def test_incoherent_fallback_decode_is_refused_not_returned(monkeypatch):
    from src import parser

    snapshot = json.loads(golden.snapshot_path("braxis-holdout").read_text(encoding="utf-8"))
    monkeypatch.setattr(parser, "build_payload", _corrupting(parser.build_payload, siegeDamage=0))
    with golden.forced_protocol_fallback(snapshot["m_baseBuild"]) as fallback_build:
        with pytest.raises(parser.ReplayIncoherentDecodeError) as excinfo:
            golden.parse("braxis-holdout")
    err = excinfo.value
    assert isinstance(err, parser.ReplayParseError)  # handled like any parse error by ingestion
    assert (err.base_build, err.fallback_build) == (snapshot["m_baseBuild"], fallback_build)
    assert err.issues == ["siegeDamage=0 for every player"]
    assert str(snapshot["m_baseBuild"]) in str(err)


def test_exact_decoder_payload_is_not_run_through_the_fallback_guard(monkeypatch):
    """With the exact decoder there is no wire-format doubt: other guards own parser bugs."""
    from src import parser

    real_resolve = parser._resolve_protocol
    monkeypatch.setattr(parser, "_resolve_protocol", lambda header: (real_resolve(header)[0], None))
    monkeypatch.setattr(parser, "build_payload", _corrupting(parser.build_payload, siegeDamage=0))
    payload = golden.parse("braxis-holdout")
    assert all(p["siegeDamage"] == 0 for p in payload["players"])


# -- decoder provenance (PARSER_VERSION 1.21) ------------------------------------------------
# `protocolBuild` tells the API which decoder produced a match, so fallback-decoded matches can be
# counted per build (GET /admin/errors/decoders) and resynced if a later heroprotocol proves the
# fallback wrong for that build.


@pytest.mark.parametrize("name", PLAYED_FIXTURES)
def test_protocol_build_is_the_decoder_actually_used(name):
    payload = golden.parse(name)
    base_build = payload["m_baseBuild"]
    expected = base_build if base_build in KNOWN_PROTOCOL_BUILDS else max(KNOWN_PROTOCOL_BUILDS)
    assert payload["protocolBuild"] == expected


def test_protocol_build_records_a_forced_fallback():
    snapshot = json.loads(golden.snapshot_path("braxis-holdout").read_text(encoding="utf-8"))
    with golden.forced_protocol_fallback(snapshot["m_baseBuild"]) as fallback_build:
        payload = golden.parse("braxis-holdout")
    assert payload["protocolBuild"] == fallback_build != payload["m_baseBuild"]


def test_protocol_build_is_the_replay_build_with_the_exact_decoder(monkeypatch):
    from src import parser

    real_resolve = parser._resolve_protocol
    monkeypatch.setattr(parser, "_resolve_protocol", lambda header: (real_resolve(header)[0], None))
    payload = golden.parse("braxis-holdout")
    assert payload["protocolBuild"] == payload["m_baseBuild"]


def test_protocol_build_is_volatile_so_a_heroprotocol_bump_alone_leaves_the_golden_unchanged():
    payload = golden.parse("standard-battlefield-of-eternity")
    assert golden.normalize(payload) == golden.normalize({**payload, "protocolBuild": payload["m_baseBuild"]})
