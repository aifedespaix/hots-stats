"""Plausibility guard for a payload decoded through the protocol *fallback*.

A replay whose `m_baseBuild` is newer than every bundled `heroprotocol` decoder is decoded with the
newest older one (`parser._build_protocol`). That is usually fine -- the wire format rarely changes
between builds -- but when it does, the decoder reads fields at the wrong offsets and produces a
payload that parses without raising yet is garbage (zeros, missing heroes, nonsense teams...).

`coherence_issues` lists what is manifestly impossible for a real, concluded 5v5 game. It was the
golden tests' guard (tests/golden_replays.py) before it ran in production: `parser.parse_replay`
now raises `parser.ReplayIncoherentDecodeError` for a fallback decode that trips it, instead of
uploading those numbers as if they were a real game.
"""

from __future__ import annotations

from typing import Any

# Checked for "every player is at 0": a decoder reading the wrong offsets typically zeroes whole
# score columns, while no real concluded game has, say, zero siege damage for all ten players.
_NEVER_ALL_ZERO_FIELDS = ("heroDamage", "siegeDamage", "deaths", "experienceContribution", "level")


def coherence_issues(payload: dict[str, Any]) -> list[str]:
    """Manifestly impossible results for a real, concluded 5v5 game -- what a decoder built for
    another game build typically produces when the wire format did change under it (fields read
    at the wrong offset: zeros, missing heroes, a nonsense duration...). Empty when coherent.

    Deliberately coarse: a legitimate replay must never trip it (a mirror QuickMatch has the same
    hero on both teams, a healer can deal little damage...), so only checks no real game fails.
    Issue texts carry no player identity, so the same breakage on many replays reads the same."""
    issues: list[str] = []
    duration = payload.get("durationSeconds") or 0
    if duration <= 0:
        issues.append(f"durationSeconds={duration}")
    players = payload.get("players") or []
    if len(players) != 10:
        issues.append(f"{len(players)} players")
    missing_hero = sum(1 for p in players if not p.get("heroId"))
    if missing_hero:
        issues.append(f"no hero for {missing_hero} player(s)")
    if not payload.get("map"):
        issues.append("no map")
    teams = sorted(p.get("team") for p in players)
    if teams != [0] * 5 + [1] * 5:
        issues.append(f"teams={teams}")
    winning_teams = {p.get("team") for p in players if p.get("winner")}
    if len(winning_teams) != 1 or sum(1 for p in players if p.get("winner")) != 5:
        issues.append("not exactly one winning team of 5")
    for field in _NEVER_ALL_ZERO_FIELDS:
        if players and all(not p.get(field) for p in players):
            issues.append(f"{field}=0 for every player")
    if not any((payload.get("timeline") or {}).values()):
        issues.append("empty timeline")
    return issues
