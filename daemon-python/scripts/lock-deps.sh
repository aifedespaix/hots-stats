#!/usr/bin/env bash
# Regenerates the pinned dependency locks from pyproject.toml (run from daemon-python/, needs uv:
# https://docs.astral.sh/uv/). Re-run after editing pyproject.toml's dependencies, or with
# `--upgrade` to move every pin to the latest allowed version, and commit the result.
#
#   requirements/windows-build.txt  -- what build-daemon.yml installs before Nuitka (the shipped exe)
#   requirements/ci.txt             -- what ci.yml's daemon-tests job installs (Linux, pytest)
#
# No hashes: `heroprotocol` is a git dependency, which pip's --require-hashes mode can't verify;
# it is pinned by tag in pyproject.toml instead.
set -euo pipefail
cd "$(dirname "$0")/.."
common=(--python-version 3.11 --no-header --quiet "$@")
uv pip compile pyproject.toml --extra build --python-platform x86_64-pc-windows-msvc \
  "${common[@]}" -o requirements/windows-build.txt
uv pip compile pyproject.toml --extra dev --python-platform x86_64-unknown-linux-gnu \
  "${common[@]}" -o requirements/ci.txt
