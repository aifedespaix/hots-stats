"""Compares, replay by replay, a decode through the protocol fallback with an exact decode.

    python scripts/compare_fallback.py <replay.StormReplay>...     # from daemon-python/

For each replay of build B, parses it twice and compares `golden.compact_snapshot` of both:

- *exact*: a normal `parse_replay` -- B's own `heroprotocol` decoder, when the installed
  `heroprotocol` bundles it;
- *fallback*: the same parse inside `tests.golden_replays.forced_protocol_fallback(B)`, i.e. the
  newest decoder strictly older than B, which is what a daemon whose `heroprotocol` predates B
  did with that replay (and stored with `protocolBuild != baseBuild`).

Prints the build, both decoders and every snapshot field that differs (one line per player for
`players`). This is the per-build answer step 4 of the heroprotocol-upgrade issue
(`check_heroprotocol_release.py`) needs: equal means the fallback was right for B, so the matches
stored through it need no resync.

Exit code: 0 every replay identical, 1 at least one differs (or the fallback decode is refused as
incoherent / fails while the exact one works), 2 nothing comparable for at least one replay and no
diff anywhere (no exact decoder bundled for B -- upgrade `heroprotocol` first --, an unreadable
file, or a replay the parser skips).
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path
from typing import Any

_DAEMON_DIR = Path(__file__).resolve().parent.parent
if str(_DAEMON_DIR) not in sys.path:
    sys.path.insert(0, str(_DAEMON_DIR))

SAME, DIFF, UNCOMPARABLE = 0, 1, 2


def snapshot_diff(exact: dict[str, Any], fallback: dict[str, Any]) -> list[str]:
    """Human-readable lines, one per differing snapshot field (per player for `players`)."""
    lines: list[str] = []
    for key in sorted(set(exact) | set(fallback)):
        a, b = exact.get(key), fallback.get(key)
        if a == b:
            continue
        if key == "players" and isinstance(a, list) and isinstance(b, list) and len(a) == len(b):
            for index, (pa, pb) in enumerate(zip(a, b)):
                fields = sorted(f for f in set(pa) | set(pb) if pa.get(f) != pb.get(f))
                if fields:
                    who = pa.get("battletag") or pb.get("battletag") or f"#{index}"
                    changes = ", ".join(f"{f}: {pa.get(f)!r} -> {pb.get(f)!r}" for f in fields)
                    lines.append(f"players[{index}] {who}: {changes}")
        else:
            lines.append(f"{key}: {a!r} -> {b!r}")
    return lines


def _decode(path: Path) -> dict[str, Any]:
    from src.parser import parse_replay

    payload = parse_replay(path)
    payload.pop("_pendingSpatialSample", None)
    return payload


def compare(path: Path) -> tuple[int, list[str]]:
    """(status, report lines) for one replay; status is SAME, DIFF or UNCOMPARABLE."""
    from src.parser import ReplayParseError
    from tests import golden_replays as golden

    try:
        exact = _decode(path)
    except ReplayParseError as err:
        return UNCOMPARABLE, [f"{path.name}: exact decode failed, nothing to compare ({err})"]
    base_build = exact["m_baseBuild"]
    head = f"{path.name}: baseBuild {base_build}"
    if exact.get("protocolBuild") != base_build:
        return UNCOMPARABLE, [
            f"{head}: no exact decoder bundled (decoded by {exact.get('protocolBuild')}); "
            "upgrade heroprotocol first, nothing to compare"
        ]
    with golden.forced_protocol_fallback(base_build) as fallback_build:
        try:
            fallback = _decode(path)
        except ReplayParseError as err:
            return DIFF, [f"{head}: exact {base_build} vs fallback {fallback_build}: fallback decode refused ({err})"]
    lines = snapshot_diff(golden.compact_snapshot(exact), golden.compact_snapshot(fallback))
    verdict = f"{len(lines)} field(s) differ" if lines else "identical"
    return (DIFF if lines else SAME), [f"{head}: exact {base_build} vs fallback {fallback_build}: {verdict}"] + [
        f"  {line}" for line in lines
    ]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("replays", nargs="+", type=Path, help=".StormReplay files")
    args = parser.parse_args(argv)

    statuses = []
    for path in args.replays:
        status, lines = compare(path)
        statuses.append(status)
        print("\n".join(lines))
    if DIFF in statuses:
        return DIFF
    return UNCOMPARABLE if UNCOMPARABLE in statuses else SAME


if __name__ == "__main__":
    sys.exit(main())
