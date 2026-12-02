import importlib.util
import json
from pathlib import Path

import pytest

_SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "check_heroprotocol_release.py"
_spec = importlib.util.spec_from_file_location("check_heroprotocol_release", _SCRIPT)
check = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(check)


def test_reads_the_real_pin_and_it_matches_the_constant():
    from src import constants

    assert check.pinned_version(check.PYPROJECT.read_text(encoding="utf-8")) == constants.HEROPROTOCOL_VERSION


def test_latest_tag_is_compared_numerically_not_by_name():
    tags = [{"name": "v2.55.9.90000"}, {"name": "v2.55.15.96477"}, {"name": "v2.55.16.98785"}, {"name": "nightly"}]
    assert check.latest_tag_version(tags) == "2.55.16.98785"
    assert check.latest_tag_version([{"name": "junk"}]) is None


@pytest.mark.parametrize(("latest", "newer"), [("2.55.16.98785", "true"), ("2.55.15.96477", "false")])
def test_main_writes_outputs_and_the_issue_body_only_when_newer(tmp_path, monkeypatch, latest, newer):
    pyproject = tmp_path / "pyproject.toml"
    pyproject.write_text(
        '[project]\nname = "x"\ndependencies = ["heroprotocol @ git+https://github.com/Blizzard/heroprotocol.git@v2.55.15.96477"]\n',
        encoding="utf-8",
    )
    tags = tmp_path / "tags.json"
    tags.write_text(json.dumps([{"name": f"v{latest}"}, {"name": "v2.55.15.96477"}]), encoding="utf-8")
    output = tmp_path / "out"
    body = tmp_path / "body.md"
    monkeypatch.setenv("GITHUB_OUTPUT", str(output))

    assert check.main([str(tags), "--pyproject", str(pyproject), "--issue-body", str(body)]) == 0

    assert f"newer={newer}" in output.read_text(encoding="utf-8")
    assert body.exists() == (newer == "true")
    if body.exists():
        text = body.read_text(encoding="utf-8")
        for step in ("generate_protocol_manifest.py", "lock-deps.sh", "python -m tests.golden_replays", "PARSER_VERSION"):
            assert step in text


def test_issue_body_explains_how_to_weigh_a_min_parser_version_bump_with_the_decoder_counts():
    text = check.issue_body("2.55.15.96477", "2.55.18.98800")
    # Where the counts are, and what they count.
    for needle in ("/admin/errors", "Matchs décodés par fallback", "GET /admin/errors/decoders", "protocolBuild"):
        assert needle in text
    # Which rows matter for *this* release: builds the new decoder now covers.
    assert "`baseBuild <= 98800`" in text
    # The decision: only a changed golden *and* stored matches justify the global resync.
    assert "changed for B, count 0: nothing stored to fix, no bump" in text
    assert "MIN_PARSER_VERSION" in text and "invalidate_stale" in text
    assert "forced_protocol_fallback" in text
    # Step 4 points at the per-replay comparison tool, which must exist where it says.
    step4 = text.split("\n4. ", 1)[1].split("\n5. ", 1)[0]
    assert "python scripts/compare_fallback.py" in step4
    assert (check.PYPROJECT.parent / "scripts" / "compare_fallback.py").is_file()
    # Pre-1.21 matches have no provenance: the issue says how to count them anyway.
    assert "protocol_build IS NULL AND game_version LIKE '%.B'" in text
    # Steps stay numbered in order.
    steps = [int(line.split(".", 1)[0]) for line in text.splitlines() if line[:2].rstrip(".").isdigit()]
    assert steps == list(range(1, 8))
