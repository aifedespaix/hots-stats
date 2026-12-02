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
4. `python -m tests.golden_replays` to regenerate the golden snapshots, then **review the diff**:
   - no diff: the fallback was already decoding these builds correctly;
   - a diff: the fallback was wrong for some build -- check which matches were stored from it.
   `test_fixtures_exercise_the_real_protocol_fallback` fails once every fixture build has an exact
   decoder: add a fixture from a newer build (see `debug/`) or drop that test as its docstring says.
5. `pytest -q`.
6. Decide on versions (CLAUDE.md, "Two independent version gates"):
   - `PARSER_VERSION` / `MIN_PARSER_VERSION`: bump **only** if the snapshots changed, i.e. stored
     matches decoded by the fallback hold different data. Replays refused as incoherent need no
     bump: their retry budget is keyed on the heroprotocol version too (`parse_attempt_key`).
   - `MIN_RELIABLE_STATS_PARSER_VERSION`: only if stored combat stats were wrong.
   - `MIN_HEROPROTOCOL_VERSION` (`apps/api/src/constants.ts`): only if a build cannot be read at
     all without the new decoder, to make old daemons self-update.
7. Release the daemon (`.github/workflows/build-daemon.yml`) and close this issue.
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
