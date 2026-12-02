"""Compares the `heroprotocol` tag pinned in pyproject.toml with Blizzard's newest release tag.

Used by .github/workflows/heroprotocol-watch.yml (weekly): it fetches the tag list with
`gh api repos/Blizzard/heroprotocol/tags` and pipes it here. Writes `pinned`, `latest` and
`newer` (true/false) to $GITHUB_OUTPUT when set, and with `--issue-body FILE` the issue text with
the upgrade procedure. Stdlib only, so it runs before any dependency is installed:

    gh api 'repos/Blizzard/heroprotocol/tags?per_page=100' | python scripts/check_heroprotocol_release.py -
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tomllib
from pathlib import Path

PYPROJECT = Path(__file__).resolve().parent.parent / "pyproject.toml"
_PIN_RE = re.compile(r"^heroprotocol\s*@\s*git\+https://github\.com/Blizzard/heroprotocol(?:\.git)?@v(?P<version>[\d.]+)$")
_TAG_RE = re.compile(r"^v?(?P<version>\d+(?:\.\d+)+)$")


def parse_version(version: str) -> tuple[int, ...]:
    return tuple(int(part) for part in version.split("."))


def pinned_version(pyproject_text: str) -> str:
    """The `vX.Y.Z.BUILD` tag of the `heroprotocol @ git+...` dependency."""
    dependencies = tomllib.loads(pyproject_text)["project"]["dependencies"]
    for dependency in dependencies:
        match = _PIN_RE.match(dependency.strip())
        if match:
            return match.group("version")
    raise ValueError("no `heroprotocol @ git+https://github.com/Blizzard/heroprotocol@v...` pin in pyproject.toml")


def latest_tag_version(tags: list[dict]) -> str | None:
    """Highest version among release-shaped tag names (the API lists tags by name, not version)."""
    versions = [m.group("version") for t in tags if (m := _TAG_RE.match(str(t.get("name", ""))))]
    return max(versions, key=parse_version, default=None)


def issue_body(pinned: str, latest: str) -> str:
    build = latest.rsplit(".", 1)[-1]
    return f"""A newer `heroprotocol` release is out: **v{latest}** (pinned: v{pinned}).

Replays of builds newer than the pinned decoders are decoded through the parser's protocol
fallback (`daemon-python/src/parser.py`, `_resolve_protocol`), and a fallback decode that fails
`src/coherence.py` is refused (`ReplayIncoherentDecodeError`, reported as a `parse` error with its
build -- see `/admin/errors`). `GET /ingest/version`'s `latestSeenBaseBuild` shows the newest
build players are uploading.

Nothing was pushed automatically. Procedure (from `daemon-python/`):

1. Bump the pin in `pyproject.toml` to `@v{latest}`, and `HEROPROTOCOL_VERSION` in
   `src/constants.py` (`tests/test_error_reporter.py` fails if they drift).
2. `pip install -e ".[dev]"` then `python assets/generate_protocol_manifest.py` to regenerate
   `src/_protocol_versions.py` (must now list {build}).
3. `scripts/lock-deps.sh` (needs uv) to re-pin `requirements/*.txt`.
4. `python -m tests.golden_replays` to regenerate the golden snapshots, then **review the diff**.
   `protocolBuild` (the decoder used) is a volatile field there, so the diff only shows *data*:
   - no diff: the fallback was already decoding these builds correctly;
   - a diff on a fixture: the fallback was wrong for that fixture's `m_baseBuild` (call it B).
   `test_fixtures_exercise_the_real_protocol_fallback` fails once every fixture build has an exact
   decoder: add a fixture from a newer build (see `debug/`) or drop that test as its docstring says.
   For a build players uploaded that no fixture covers (or to confirm a fixture's build), run
   `python scripts/compare_fallback.py <replay of B>...` on one or more replays of B: it prints
   the build and every `compact_snapshot` field that differs between a decode through
   `tests.golden_replays.forced_protocol_fallback(B)` and the exact decoder now bundled.
   Exit 0 = identical (the fallback was right for B), 1 = a diff (or the fallback decode is
   refused as incoherent), 2 = nothing to compare (no exact decoder for B in this heroprotocol).
5. `pytest -q`.
6. Weigh the stored matches with **`/admin/errors` → "Matchs décodés par fallback"** (web, admin;
   `GET /admin/errors/decoders`): one row per `(baseBuild, protocolBuild)` with its match count,
   for every match stored with `protocolBuild != baseBuild` (daemon PARSER_VERSION >= 1.21). The
   rows with `baseBuild <= {build}` are exactly the matches this release can now decode exactly.
   For each such build B:
   - golden/comparison unchanged for B (step 4): nothing to resync, whatever its count -- those
     matches hold the same data the exact decoder gives;
   - changed for B, count 0: nothing stored to fix, no bump (new uploads use the exact decoder);
   - changed for B, count > 0: those matches hold wrong data. Bump `PARSER_VERSION`
     (`src/constants.py`, changelog naming B, the old `protocolBuild` and the count) **and**
     `MIN_PARSER_VERSION` (`apps/api/src/constants.ts`) to it: every daemon then resyncs every
     replay stored below it (`SyncState.invalidate_stale`) -- the fallback-decoded ones included,
     re-uploaded with `protocolBuild = B`. That resync is global (all matches, all players, only
     replays still on disk), so the counts are what justifies it: a handful of matches on a build
     nobody plays any more may not be worth it. Add `MIN_RELIABLE_STATS_PARSER_VERSION` only if
     their combat stats were wrong.
   Matches stored before 1.21 have no `protocolBuild` (the page shows how many): ones of build B
   were fallback-decoded too if B was newer than the decoder bundled at the time. Count them with
   `SELECT count(*) FROM matches WHERE protocol_build IS NULL AND game_version LIKE '%.B'`.
   Otherwise (CLAUDE.md, "Version gates"): replays refused as incoherent need no
   bump, their retry budget is keyed on the heroprotocol version too (`parse_attempt_key`); and
   `MIN_HEROPROTOCOL_VERSION` (`apps/api/src/constants.ts`) only if a build cannot be read at all
   without the new decoder, to make old daemons self-update.
7. Release the daemon (`.github/workflows/build-daemon.yml`: published as a beta), check its row in
   `/admin/errors` ("Par version du daemon"), promote it (`.github/workflows/promote-daemon.yml`)
   and close this issue.
"""


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tags_json", help="JSON tag list from the GitHub API, or - for stdin")
    parser.add_argument("--pyproject", type=Path, default=PYPROJECT)
    parser.add_argument("--issue-body", type=Path, help="write the issue markdown here when newer")
    args = parser.parse_args(argv)

    raw = sys.stdin.read() if args.tags_json == "-" else Path(args.tags_json).read_text(encoding="utf-8")
    pinned = pinned_version(args.pyproject.read_text(encoding="utf-8"))
    latest = latest_tag_version(json.loads(raw))
    if latest is None:
        print("no release tag found", file=sys.stderr)
        return 1
    newer = parse_version(latest) > parse_version(pinned)
    print(f"pinned v{pinned}, latest v{latest}: {'NEWER' if newer else 'up to date'}")
    if newer and args.issue_body:
        args.issue_body.write_text(issue_body(pinned, latest), encoding="utf-8")
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as handle:
            handle.write(f"pinned={pinned}\nlatest={latest}\nnewer={'true' if newer else 'false'}\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
