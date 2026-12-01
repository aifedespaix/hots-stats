"""Golden tests of `parser.parse_replay` against real `.StormReplay` files.

Fixtures live in `tests/fixtures/replays/` (a few files picked from the repo's `debug/` folder:
a standard map, Braxis Holdout, an ARAM, and a sandbox game with AI players, which must raise
`ReplaySkipped`). For each `<name>.StormReplay`:

- `<name>.snapshot.json` -- compact snapshot of the key fields (map, mode, duration, per-player
  battletag/hero/team/winner/K/D/A/hero damage, timeline event counts...), what the golden
  test compares against;
- `<name>.payload.json` (only for `FULL_PAYLOAD_FIXTURES`) -- the whole payload, also compared
  by the golden test and validated against the API's Zod `replayPayloadSchema` by
  `packages/shared-types/src/replay-payload.fixtures.test.ts`.

Every fixture is from a build newer than the bundled `heroprotocol` (97650/97771 vs 96477), so
these also guard the protocol *fallback* (`parser._build_protocol`): `coherence_issues` and
`forced_protocol_fallback` below make a decode that went wrong fail loudly (see
test_parser_golden.py).

Regenerate after an intended parser change (and review the diff!):

    python -m tests.golden_replays          # from daemon-python/
    pytest tests/test_parser_golden.py --update-golden
"""

from __future__ import annotations

import json
import sys
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

FIXTURES_DIR = Path(__file__).parent / "fixtures" / "replays"
# Map slug of each fixture, for its fake calibration (a wrong map detection shows up as a
# snapshot diff on `map` *and* a missing `spatial` block).
FIXTURE_MAPS = {
    "aram-industrial-district": "industrial-district",
    "braxis-holdout": "braxis-holdout",
    "sandbox-ai": "cursed-hollow",
    "standard-battlefield-of-eternity": "battlefield-of-eternity",
}
FULL_PAYLOAD_FIXTURES = {"standard-battlefield-of-eternity"}
# Fake spatial calibration covering the whole map in a single layer, so the `spatial` block is
# exercised without depending on the API's real calibrations. Passed inside a non-empty dict:
# `build_payload` treats an empty one as "no calibrations at all".
FAKE_BOUNDS = {"minX": 0, "maxX": 260, "minY": 0, "maxY": 260}
# Fields that legitimately change without the parsed data changing.
VOLATILE_FIELDS = ("parserVersion",)

PLAYER_FIELDS = ("battletag", "heroId", "team", "winner", "kills", "deaths", "assists", "heroDamage")


def fixture_names() -> list[str]:
    return sorted(p.name.removesuffix(".StormReplay") for p in FIXTURES_DIR.glob("*.StormReplay"))


def replay_path(name: str) -> Path:
    return FIXTURES_DIR / f"{name}.StormReplay"


def snapshot_path(name: str) -> Path:
    return FIXTURES_DIR / f"{name}.snapshot.json"


def payload_path(name: str) -> Path:
    return FIXTURES_DIR / f"{name}.payload.json"


def parse(name: str) -> dict[str, Any]:
    """Parses fixture `name` the way the daemon does, with a fake calibration for its map.
    Raises `ReplaySkipped` for the sandbox fixture."""
    from src.parser import parse_replay

    calibrations = {FIXTURE_MAPS[name]: {"": dict(FAKE_BOUNDS)}}
    payload = parse_replay(replay_path(name), calibrations=calibrations)
    payload.pop("_pendingSpatialSample", None)  # never uploaded as part of the payload
    return payload


def normalize(payload: dict[str, Any]) -> dict[str, Any]:
    """`payload` through a JSON round trip (tuples -> lists...), minus `VOLATILE_FIELDS`."""
    data = json.loads(json.dumps(payload))
    for field in VOLATILE_FIELDS:
        data.pop(field, None)
    return data


def coherence_issues(payload: dict[str, Any]) -> list[str]:
    """Manifestly impossible results for a real, concluded 5v5 game -- what a decoder built for
    another game build typically produces when the wire format did change under it (fields read
    at the wrong offset: zeros, missing heroes, a nonsense duration...). Empty when coherent.

    Deliberately coarse: a legitimate replay must never trip it (a mirror QuickMatch has the same
    hero on both teams, a healer can deal little damage...), so only checks no real game fails."""
    issues: list[str] = []
    duration = payload.get("durationSeconds") or 0
    if duration <= 0:
        issues.append(f"durationSeconds={duration}")
    players = payload.get("players") or []
    if len(players) != 10:
        issues.append(f"{len(players)} players")
    missing_hero = [p.get("battletag") for p in players if not p.get("heroId")]
    if missing_hero:
        issues.append(f"no hero for {missing_hero}")
    if not payload.get("map"):
        issues.append("no map")
    teams = sorted(p.get("team") for p in players)
    if teams != [0] * 5 + [1] * 5:
        issues.append(f"teams={teams}")
    winning_teams = {p.get("team") for p in players if p.get("winner")}
    if len(winning_teams) != 1 or sum(1 for p in players if p.get("winner")) != 5:
        issues.append("not exactly one winning team of 5")
    for field in ("heroDamage", "siegeDamage", "deaths", "experienceContribution", "level"):
        if players and all(not p.get(field) for p in players):
            issues.append(f"{field}=0 for every player")
    if not any((payload.get("timeline") or {}).values()):
        issues.append("empty timeline")
    return issues


@contextmanager
def forced_protocol_fallback(base_build: int) -> Iterator[int]:
    """Makes `parser` decode a replay of `base_build` the way it decodes a build `heroprotocol`
    doesn't know yet: the exact protocol module is unavailable and the newest *older* one is
    used instead. Yields that fallback build. Keeps the fallback path tested even once a
    `heroprotocol` bump ships an exact decoder for every fixture's build."""
    from src import parser

    older = tuple(b for b in parser.KNOWN_PROTOCOL_BUILDS if b < base_build)
    real_module = parser._protocol_module

    def _module(build: int):
        if build >= base_build:
            raise ModuleNotFoundError(f"heroprotocol.versions.protocol{build:05d} (forced fallback)")
        return real_module(build)

    saved = parser.KNOWN_PROTOCOL_BUILDS
    parser.KNOWN_PROTOCOL_BUILDS = older
    parser._protocol_module = _module
    try:
        yield max(older)
    finally:
        parser.KNOWN_PROTOCOL_BUILDS = saved
        parser._protocol_module = real_module


def compact_snapshot(payload: dict[str, Any]) -> dict[str, Any]:
    timeline = payload.get("timeline") or {}
    spatial = payload.get("spatial")
    return {
        "replayHash": payload["replayHash"],
        "m_baseBuild": payload["m_baseBuild"],
        "gameVersion": payload["gameVersion"],
        "map": payload["map"],
        "gameMode": payload["gameMode"],
        "region": payload["region"],
        "playedAt": payload["playedAt"],
        "durationSeconds": payload["durationSeconds"],
        "players": [{field: player.get(field) for field in PLAYER_FIELDS} for player in payload["players"]],
        "timelineCounts": {key: len(value) for key, value in sorted(timeline.items())},
        "spatial": None
        if spatial is None
        else {
            "schemaVersion": spatial.get("schemaVersion"),
            "grid": spatial.get("grid"),
            "presencePlayers": len(spatial.get("presence") or []),
            "trajectoryPlayers": len(spatial.get("trajectories") or []),
        },
    }


def expected_for(name: str) -> dict[str, Any]:
    """What the snapshot file must contain for fixture `name` (computed by parsing it)."""
    from src.parser import ReplaySkipped

    try:
        payload = parse(name)
    except ReplaySkipped as err:
        return {"skipped": str(err)}
    return compact_snapshot(payload)


def _snapshot_text(data: dict[str, Any]) -> str:
    """One top-level field per line and one player per line: compact, yet a stats change shows
    up in a diff as exactly the player(s) it affects."""
    lines = []
    for key, value in data.items():
        if key == "players":
            players = ",\n".join(f"  {json.dumps(p, ensure_ascii=False)}" for p in value)
            lines.append(f' "players": [\n{players}\n ]')
        else:
            lines.append(f" {json.dumps(key)}: {json.dumps(value, ensure_ascii=False)}")
    return "{\n" + ",\n".join(lines) + "\n}\n"


def regenerate(names: list[str] | None = None) -> list[Path]:
    written: list[Path] = []
    for name in names or fixture_names():
        snapshot_path(name).write_text(_snapshot_text(expected_for(name)), encoding="utf-8")
        written.append(snapshot_path(name))
        if name in FULL_PAYLOAD_FIXTURES:
            # The full payload keeps `parserVersion` (the Zod schema requires it).
            text = json.dumps(parse(name), ensure_ascii=False, separators=(",", ":"))
            payload_path(name).write_text(text + "\n", encoding="utf-8")
            written.append(payload_path(name))
    return written


if __name__ == "__main__":
    for written_path in regenerate(sys.argv[1:] or None):
        print(f"wrote {written_path}")
