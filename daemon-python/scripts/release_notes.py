"""Writes the release notes of a daemon release (markdown), for .github/workflows/build-daemon.yml.

    python scripts/release_notes.py --version 1.0.72 [--previous-tag v1.0.71] [--output notes.md]

The notes carry what the API and the admin need to know about a release: the app version, the
`PARSER_VERSION` with its changelog entry (the comment block above it in `src/constants.py`,
e.g. 1.21's `protocolBuild`), the bundled `heroprotocol` and its newest decoder build (the value
of the API's `LATEST_DAEMON_PROTOCOL_BUILD`), and the daemon commits since the previous tag.
They go both into the Velopack package (`vpk pack --releaseNotes`, shown by the updater) and into
the GitHub Release body. Stdlib only.
"""

from __future__ import annotations

import argparse
import re
import subprocess
import sys
from pathlib import Path

_DAEMON_DIR = Path(__file__).resolve().parent.parent
CONSTANTS = _DAEMON_DIR / "src" / "constants.py"
PROTOCOL_VERSIONS = _DAEMON_DIR / "src" / "_protocol_versions.py"

_ASSIGN_RE = r'^{name}\s*=\s*"(?P<value>[^"]+)"'
# A changelog entry starts with "# X.Y:" or "# (YYYY-MM, ...)"; anything else in the block continues it.
_ENTRY_START_RE = re.compile(r"^#\s*(?:\d+\.\d+:|\(\d{4}-\d{2})")


def constant(source: str, name: str) -> str:
    match = re.search(_ASSIGN_RE.format(name=name), source, re.MULTILINE)
    if not match:
        raise ValueError(f"{name} not found in constants.py")
    return match.group("value")


def parser_changelog_entry(source: str, version: str) -> str:
    """The changelog comment of `version` in the block above `PARSER_VERSION = ...`, unwrapped."""
    lines = source.splitlines()
    end = next(i for i, line in enumerate(lines) if re.match(_ASSIGN_RE.format(name="PARSER_VERSION"), line))
    start = None
    for i in range(end - 1, -1, -1):
        if not lines[i].startswith("#"):
            break
        if re.match(rf"^#\s*{re.escape(version)}:", lines[i]):
            start = i
            break
    if start is None:
        raise ValueError(f"no changelog entry for PARSER_VERSION {version} above it in constants.py")
    entry = [lines[start]]
    for line in lines[start + 1 : end]:
        if _ENTRY_START_RE.match(line):
            break
        entry.append(line)
    text = " ".join(line.lstrip("#").strip() for line in entry)
    return re.sub(rf"^{re.escape(version)}:\s*", "", text)


def newest_protocol_build(source: str) -> int:
    body = source.split("KNOWN_PROTOCOL_BUILDS", 1)[1].split("(", 1)[1].split(")", 1)[0]
    return max(int(token) for token in re.findall(r"\d+", body))


def daemon_commits(previous_tag: str) -> list[str]:
    result = subprocess.run(
        ["git", "log", "--no-merges", "--format=%s", f"{previous_tag}..HEAD", "--", str(_DAEMON_DIR)],
        capture_output=True,
        text=True,
        check=True,
        cwd=_DAEMON_DIR,
    )
    return [s for s in result.stdout.splitlines() if s and not s.startswith("chore(daemon): release v")]


def release_notes(version: str, constants_source: str, protocol_source: str, commits: list[str] | None) -> str:
    parser_version = constant(constants_source, "PARSER_VERSION")
    lines = [
        f"## HotS Analytics Daemon v{version}",
        "",
        f"- **PARSER_VERSION {parser_version}** -- {parser_changelog_entry(constants_source, parser_version)}",
        f"- heroprotocol {constant(constants_source, 'HEROPROTOCOL_VERSION')}, newest bundled decoder: "
        f"build {newest_protocol_build(protocol_source)} (replays of a newer build go through the protocol "
        "fallback and are uploaded with that `protocolBuild`).",
    ]
    if commits:
        lines += ["", "### Changes", "", *(f"- {subject}" for subject in commits)]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--version", required=True, help="app version of the release, without the v")
    parser.add_argument("--previous-tag", help="list the daemon commits since this tag")
    parser.add_argument("--output", type=Path, help="write here instead of stdout")
    args = parser.parse_args(argv)

    commits = daemon_commits(args.previous_tag) if args.previous_tag else None
    notes = release_notes(
        args.version,
        CONSTANTS.read_text(encoding="utf-8"),
        PROTOCOL_VERSIONS.read_text(encoding="utf-8"),
        commits,
    )
    if args.output:
        args.output.write_text(notes, encoding="utf-8")
    else:
        sys.stdout.write(notes)
    return 0


if __name__ == "__main__":
    sys.exit(main())
