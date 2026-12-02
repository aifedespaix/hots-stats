"""Parses a `.StormReplay` file into a dict matching `replayPayloadSchema`.

Built on top of Blizzard's official `heroprotocol` package, which only
decodes the *binary encoding* of a replay — it has no notion of what a
"kill" or a "game mode" is. The event names, stat field names, map/game-mode
ids and hero attribute codes used below are cross-checked against the
community-maintained `hots-parser` project (MIT,
https://github.com/ebshimizu/hots-parser) and its real-replay test
fixtures, since they aren't documented anywhere in `heroprotocol` itself.
Hero resolution specifically (`_attribute_scope_by_player_list_index`)
instead follows `Heroes.ReplayParser` (MIT,
https://github.com/Heroes-Profile/Heroes.ReplayParser, the parser behind
HeroesProfile.com) -- `hots-parser`'s approach of keying
`replay.attributes.events` by the tracker "PlayerID" doesn't reliably match
that stream's own scope numbering (see that function's docstring).
"""

from __future__ import annotations

import bisect
import datetime as dt
import importlib
import logging
import math
import re
import sys
import types
from pathlib import Path
from typing import Any, Iterator

import mpyq

# `heroprotocol`'s `versions/__init__.py` still does `import imp` at module
# scope -- solely to reach `imp.find_module`/`imp.load_module` inside its
# `list_all()`/`latest()`/`build()` helpers, none of which we call (see
# `_protocol_module` below, which imports a named submodule via `importlib`
# instead). `imp` was removed from the stdlib in Python 3.12 (PEP 594), so on
# 3.12+ that bare `import imp` blows up as soon as anything imports
# `heroprotocol.versions` (or a submodule of it) -- even though nothing we do
# ever calls into the code paths that need it. Stub it in `sys.modules` so
# that import succeeds; the stub is never actually used.
if "imp" not in sys.modules:
    try:
        import imp  # noqa: F401
    except ModuleNotFoundError:
        sys.modules["imp"] = types.ModuleType("imp")

from . import constants
from ._protocol_versions import KNOWN_PROTOCOL_BUILDS
from .coherence import coherence_issues
from .hasher import hash_replay_file

logger = logging.getLogger(__name__)

_GAMELOOPS_PER_SECOND = 16
# "Name#12345" — display names can contain most unicode letters/digits.
_BATTLETAG_RE = re.compile(r"[^\x00-\x1f\x7f#]{2,24}#\d{4,10}")


class ReplayParseError(Exception):
    """Raised when a replay can't be turned into a valid ingestion payload."""


class ReplaySkipped(ReplayParseError):
    """Raised for a replay that was read fine but is *intentionally* excluded
    from ingestion -- as opposed to `ReplayParseError` proper, which means
    something is wrong with the file or our ability to read it. A subclass
    (not a sibling exception) so any existing `except ReplayParseError`
    handler -- `parse_replay`'s own re-raise below, and any third-party
    caller that hasn't been updated -- still catches it unchanged; callers
    that care about the distinction (`ingestion.ingest_file`) match this
    subclass first.

    `reason` is a short stable code (not shown to the player) -- currently
    `"ai_player"` or `"incomplete_game"` -- so `ingestion.py`/`sync_state.py`/
    `gui.py` can count and label skips by category without parsing `str(err)`.
    """

    def __init__(self, message: str, *, reason: str) -> None:
        super().__init__(message)
        self.reason = reason


class ReplayIncoherentDecodeError(ReplayParseError):
    """A replay of a build newer than every bundled decoder, decoded through the fallback
    (`_build_protocol`), produced a payload `coherence.coherence_issues` rejects: the wire format
    changed under the old decoder. Never uploaded -- see `parse_replay`.

    A `ReplayParseError` (not an upload flagged unreliable) on purpose: nothing wrong reaches the
    API's aggregates, and the replay stays a local `error` that is retried once the daemon ships a
    `heroprotocol` with a real decoder for `base_build` (the parse retry budget is keyed on
    `constants.parse_attempt_key()`, which includes the heroprotocol version). Carries the builds so
    the `/ingest/errors` report says which one needs a decoder."""

    def __init__(self, base_build: int, fallback_build: int, issues: list[str]) -> None:
        super().__init__(
            f"Replay build {base_build} decoded with fallback protocol {fallback_build} is "
            f"incoherent ({'; '.join(issues)}); not uploading it -- needs a heroprotocol "
            "release with a decoder for this build."
        )
        self.base_build = base_build
        self.fallback_build = fallback_build
        self.issues = issues


def _s(value: bytes | str) -> str:
    """heroprotocol decodes all string-ish fields as raw bytes."""
    return value.decode("utf-8", errors="replace") if isinstance(value, bytes) else value


def _slugify(name: str) -> str:
    """Matches the slug convention documented in packages/db schema comments
    (e.g. "cursed-hollow", "li-ming"): lowercase, words joined by hyphens.
    """
    return re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")


def _prettify_pascal_case(name: str) -> str:
    """Best-effort "IndustrialDistrict" -> "Industrial District".

    Used as a fallback when a map's internal tracker name isn't a key in
    `constants.MAP_DISPLAY_NAMES` yet (a new battleground shipped before the
    lookup table was updated). Without this, `_slugify` would run directly
    on the unspaced PascalCase name and produce a malformed, wordless slug
    like "industrialdistrict" instead of "industrial-district".
    """
    return re.sub(r"(?<!^)(?=[A-Z])", " ", name).strip()


def _toon_handle(toon: dict) -> str:
    """Formats a player's Battle.net toon handle the same way the game itself
    does internally — this exact string also shows up as-is in the
    PlayerInit tracker event, which is how we correlate `m_playerList`
    entries with tracker/score events (see hots-parser's `getHeader`/
    `processReplay`, which relies on the same identity).
    """
    return f"{toon['m_region']}-{_s(toon['m_programId'])}-{toon['m_realm']}-{toon['m_id']}"


def _windows_filetime_to_iso8601(filetime: int) -> str:
    epoch_ms = filetime / 10_000 - 11_644_473_600_000
    return (
        dt.datetime.fromtimestamp(epoch_ms / 1000, tz=dt.timezone.utc)
        .isoformat(timespec="milliseconds")
        .replace("+00:00", "Z")
    )


def _game_version(header: dict) -> str:
    """"major.minor.revision.baseBuild" (e.g. "2.55.15.96477") -- the same
    4-part convention this project already uses to identify a build
    everywhere else (the `heroprotocol` git tag pinned in pyproject.toml,
    `KNOWN_PROTOCOL_BUILDS`), keyed by `m_baseBuild` rather than the
    sibling `m_build` for that same consistency: `m_baseBuild` is what
    `_build_protocol` actually selects a decoder by, so it's the one that
    unambiguously identifies "which wire format/patch this replay is on",
    whereas `m_build` can bump on a data-only hotfix that doesn't change it.
    """
    version = header["m_version"]
    return f"{version['m_major']}.{version['m_minor']}.{version['m_revision']}.{version['m_baseBuild']}"


def _extract_battletags(archive: mpyq.MPQArchive, player_list: list[dict]) -> dict[str, str]:
    """Maps a player's toon handle -> full "Name#1234" battletag.

    `replay.details` only carries the display name (no discriminator); the
    discriminator only shows up in the raw lobby buffer. We scan that buffer
    for "Name#1234" patterns and align them in order against player entries
    whose display name matches, mirroring `hots-parser`'s `getBattletags`.
    """
    try:
        raw = archive.read_file("replay.server.battlelobby")
    except KeyError:
        raw = b""

    text = (raw or b"").decode("utf-8", errors="ignore")
    candidates_by_name: dict[str, list[str]] = {}
    for candidate in _BATTLETAG_RE.findall(text):
        name = candidate.split("#", 1)[0]
        candidates_by_name.setdefault(name, []).append(candidate)

    result: dict[str, str] = {}
    for player in player_list:
        name = _s(player["m_name"])
        queue = candidates_by_name.get(name)
        if queue:
            result[_toon_handle(player["m_toon"])] = queue.pop(0)
    return result


def _protocol_module(build_number: int):
    """Imports `heroprotocol.versions.protocolNNNNN` by name.

    Deliberately not `heroprotocol.versions.build()`/`.latest()`: those pick
    the module by `os.listdir`-ing the directory next to their own
    `__file__`, which breaks under Nuitka's `--onefile` packaging (the
    compiled module's `__file__` points into the app's onefile temp
    extraction dir, but the actual protocol `.py` sources live compiled
    inside the executable, not extracted on disk at that path -- see
    `_protocol_versions.py`). A plain `importlib.import_module` goes through
    Nuitka's compiled-module registry instead, which resolves correctly.
    """
    return importlib.import_module(f"heroprotocol.versions.protocol{build_number:05d}")


def _build_protocol(header: dict):
    return _resolve_protocol(header)[0]


def _resolve_protocol(header: dict) -> tuple[Any, int | None]:
    """The decoder module for the replay's build, and the build it was made for when that is a
    *fallback* (None when `heroprotocol` has the exact decoder)."""
    base_build = header["m_version"]["m_baseBuild"]
    try:
        return _protocol_module(base_build), None
    except Exception as err:
        newest_known = max(KNOWN_PROTOCOL_BUILDS)
        if base_build > newest_known:
            # Blizzard shipped a patch before `heroprotocol` published a decoder
            # for it -- that upstream lag is routinely days to weeks. The wire
            # format essentially never changes between consecutive builds, so
            # best-effort decode with the newest build we do have rather than
            # refusing every replay until the next `heroprotocol` bump. The
            # result is checked by `coherence_issues` in `parse_replay`.
            logger.warning(
                "No `heroprotocol` decoder for replay base build %d yet; "
                "falling back to newest known build %d.",
                base_build,
                newest_known,
            )
            return _protocol_module(newest_known), newest_known
        raise ReplayParseError(
            f"Unsupported replay base build {base_build}; upgrade the `heroprotocol` package."
        ) from err


_HERO_ATTRIBUTE_ID = 4002
_PLAYER_TYPE_ATTRIBUTE_ID = 500


def _hero_attribute_code(attributes_events: dict, scope: int) -> str | None:
    """Resolves a player's hero via `replay.attributes.events` (attribute id
    4002), scoped by `scope` -- an attribute-events "scope" id, *not* a
    tracker player id (see `_attribute_scope_by_player_list_index`, which
    resolves the right one for a given `m_playerList` position).

    Deliberately *not* `m_playerList[i].m_hero` in `replay.details`: that
    field holds the *localized* hero display name (e.g. "Fénix", "Aile de
    mort" on a French client, "Lúcio" with its accent on some locales) rather
    than the stable short code `HERO_DISPLAY_NAMES` is keyed by, so using it
    directly makes every non-English replay fail hero resolution.

    As of `PARSER_VERSION` 1.2, only used as a last-resort *fallback* -- see
    `_hero_from_any_talent`/`_hero_from_unit_spawn_by_toon`, tried first, and
    `PARSER_VERSION`'s changelog for why `HeroAttributeId` itself stopped
    being trustworthy. As of 1.3, not used *at all* for ARAM, where it's
    been narrowed down to specifically that mode's shuffle/reroll pick
    leaving this attribute stale.
    """
    entries = attributes_events.get("scopes", {}).get(scope, {}).get(_HERO_ATTRIBUTE_ID)
    if not entries:
        return None
    return _s(entries[0]["value"])


def _normalize_hero_name(name: str) -> str:
    """Strips everything but letters/digits, e.g. "Kael'thas" -> "Kaelthas",
    "E.T.C." -> "ETC" -- talent ids are the hero's name immediately followed
    by the ability name, both PascalCase with no separator (see
    `_hero_from_name_prefix`)."""
    return re.sub(r"[^A-Za-z0-9]", "", name)


# A couple of `HERO_DISPLAY_NAMES` values carry an English article Blizzard's
# own internal name drops entirely -- The Butcher's talent ids and spawned
# unit type name (`HeroButcher`, cross-checked against `Heroes.ReplayParser`'s
# `Unit.cs`, MIT) start with "Butcher", not "TheButcher". Added as an extra
# candidate below, alongside (not instead of) the primary `HERO_DISPLAY_NAMES`
# entry, so either convention matches.
_EXTRA_NAME_CANDIDATES: dict[str, str] = {
    "Butcher": "The Butcher",
}


def _name_candidates() -> Iterator[tuple[str, str]]:
    for display in constants.HERO_DISPLAY_NAMES.values():
        yield _normalize_hero_name(display), display
    yield from _EXTRA_NAME_CANDIDATES.items()


# Longest-normalized-name first, so e.g. a hero whose name is a prefix of
# another's never wins by accident -- checked empirically against the
# current roster (no candidate's normalized form is a prefix of another's),
# not something this sort order can silently break if a future hero *does*
# introduce one, since the longer/more specific name is always tried first
# either way. Compared case-insensitively (`.lower()`): talent ids and
# `SUnitBornEvent` unit type names don't always agree on internal
# capitalization for the same hero -- e.g. D.Va's unit type name is
# "HeroDva" while `HERO_DISPLAY_NAMES`' "D.Va" normalizes to "DVa" -- so an
# exact-case comparison would silently fail to match one of the two sources.
_HERO_NAME_CANDIDATES: tuple[tuple[str, str], ...] = tuple(
    sorted(
        ((normalized.lower(), display) for normalized, display in _name_candidates()),
        key=lambda pair: len(pair[0]),
        reverse=True,
    )
)


def _hero_from_name_prefix(candidate: str) -> str | None:
    """Matches a PascalCase, no-separator name -- a talent id's leading
    hero-name (e.g. "DiabloSoulShield" -> "Diablo"), or a `SUnitBornEvent`
    unit type name with its "Hero" prefix already stripped -- against every
    known hero's normalized display name. `None` if no candidate matches (an
    unrecognized/very new hero not yet in `HERO_DISPLAY_NAMES`, or a name
    that doesn't fit the convention)."""
    lowered = candidate.lower()
    for normalized, display in _HERO_NAME_CANDIDATES:
        if lowered.startswith(normalized):
            return display
    return None


def _hero_from_talent_prefix(talent_id: str) -> str | None:
    """Matches a talent id's leading hero-name against every known hero's
    normalized display name -- see `_hero_from_name_prefix`."""
    return _hero_from_name_prefix(talent_id)


def _talent_ids_by_toon(tracker_events: list[dict], tracker_id_to_toon: dict[int, str]) -> dict[str, list[str]]:
    """Every tier's talent id per toon handle, in pick order, for
    `_hero_from_any_talent`. Reads `EndOfGameTalentChoices` (tracker events,
    scoped by tracker player id via `tracker_id_to_toon`), the same event
    `build_payload` reads talents from below -- a separate, independent pass
    here only because hero resolution now needs these *before* `players` is
    built."""
    talents_by_toon: dict[str, list[str]] = {}
    for event in tracker_events:
        if event.get("_event") != "NNet.Replay.Tracker.SStatGameEvent":
            continue
        if _s(event["m_eventName"]) != "EndOfGameTalentChoices":
            continue
        tracker_id = event["m_intData"][0]["m_value"]
        toon_handle = tracker_id_to_toon.get(tracker_id)
        if toon_handle is None or toon_handle in talents_by_toon:
            continue
        talents_by_toon[toon_handle] = [
            _s(entry["m_value"]) for entry in event["m_stringData"] if _s(entry["m_key"]).startswith("Tier")
        ]
    return talents_by_toon


def _hero_from_any_talent(talent_ids: list[str]) -> str | None:
    """Tries every one of a player's talent ids (see `_talent_ids_by_toon`)
    against `_hero_from_name_prefix` in pick order, returning the first
    match. More resilient than trusting a single tier alone (the previous
    behavior, which only ever looked at the first pick): a fringe
    hero-name-normalization gap or decode quirk on one tier's talent id no
    longer sinks hero resolution for that player as long as *any other*
    tier's pick matches."""
    for talent_id in talent_ids:
        hero_name = _hero_from_name_prefix(talent_id)
        if hero_name is not None:
            return hero_name
    return None


_HERO_UNIT_TYPE_PREFIX = "Hero"
_UNIT_BORN_EVENT = "NNet.Replay.Tracker.SUnitBornEvent"
_UNIT_DIED_EVENT = "NNet.Replay.Tracker.SUnitDiedEvent"


def _hero_from_unit_type_name(unit_type_name: str) -> str | None:
    """Resolves a hero from `SUnitBornEvent.m_unitTypeName` (e.g.
    "HeroLiMing"): strips the "Hero" prefix every playable hero's spawned
    unit carries, checks `constants.UNIT_TYPE_HERO_OVERRIDES` first (heroes
    whose internal unit name has no textual relationship to their current
    display name at all), then falls through to the same prefix matcher
    talent ids use."""
    if not unit_type_name.startswith(_HERO_UNIT_TYPE_PREFIX):
        return None
    stripped = unit_type_name[len(_HERO_UNIT_TYPE_PREFIX) :]
    override = constants.UNIT_TYPE_HERO_OVERRIDES.get(stripped)
    if override is not None:
        return override
    return _hero_from_name_prefix(stripped)


def _hero_from_unit_spawn_by_toon(tracker_events: list[dict], tracker_id_to_toon: dict[int, str]) -> dict[str, str]:
    """Ground-truth hero per toon handle, from the actual in-game hero unit
    that spawned under each player's control (`SUnitBornEvent`,
    `m_unitTypeName` + `m_controlPlayerId` -- confirmed against
    `heroprotocol`'s own struct layout and against `hots-parser`'s
    `playerIDMap[event.m_controlPlayerId]` lookup, which keys it by the
    *same* tracker player id space as `PlayerInit`/`EndOfGameTalentChoices`,
    i.e. `tracker_id_to_toon` applies unchanged, no offset needed).

    Used ahead of `HeroAttributeId` in the hero-resolution order (see
    `build_payload`): unlike that attribute -- written once at lobby time
    and never updated -- this reflects whichever hero the player actually
    loaded into the match with. That makes it immune to ARAM's shuffle-pick
    reroll leaving `HeroAttributeId` pointing at the player's earlier,
    discarded random assignment (very commonly surfacing as "Arthas").
    """
    hero_by_toon: dict[str, str] = {}
    for event in tracker_events:
        if event.get("_event") != _UNIT_BORN_EVENT:
            continue
        toon_handle = tracker_id_to_toon.get(event.get("m_controlPlayerId"))
        if toon_handle is None or toon_handle in hero_by_toon:
            continue
        hero_name = _hero_from_unit_type_name(_s(event["m_unitTypeName"]))
        if hero_name is not None:
            hero_by_toon[toon_handle] = hero_name
    return hero_by_toon


def _hero_unit_tags_by_toon(
    tracker_events: list[dict], tracker_id_to_toon: dict[int, str]
) -> dict[tuple[int, int], str]:
    """Every hero unit's `(m_unitTagIndex, m_unitTagRecycle)` tag -> owning
    toon handle, from every `SUnitBornEvent` for a hero-type unit -- *not*
    deduped to the first occurrence per toon like `_hero_from_unit_spawn_by_toon`
    above, since The Lost Vikings control three independently-tagged hero
    units at once (Baleog/Erik/Olaf), each needing its own tag entry. A
    respawned hero keeps its original tag (HotS fires `SUnitRevivedEvent` on
    respawn, not a fresh `SUnitBornEvent` -- confirmed against the actual
    `heroprotocol` protocol typeinfo for the pinned build, which has no other
    unit-level event that would reallocate a hero's tag mid-game), so one
    entry per hero unit for the whole match is enough.

    Used by `_extract_deaths` to identify which player's hero died on a
    `SUnitDiedEvent`, which only carries the dying unit's tag -- never a
    player id directly.
    """
    tags: dict[tuple[int, int], str] = {}
    for event in tracker_events:
        if event.get("_event") != _UNIT_BORN_EVENT:
            continue
        if _hero_from_unit_type_name(_s(event["m_unitTypeName"])) is None:
            continue
        toon_handle = tracker_id_to_toon.get(event.get("m_controlPlayerId"))
        if toon_handle is None:
            continue
        tags[(event["m_unitTagIndex"], event["m_unitTagRecycle"])] = toon_handle
    return tags


def _extract_deaths(
    tracker_events: list[dict],
    hero_unit_tags: dict[tuple[int, int], str],
    tracker_id_to_toon: dict[int, str],
    players: dict[str, dict[str, Any]],
    gates_open_loop: int,
    calibrations: dict[str, dict[str, float]] | None,
) -> list[dict[str, Any]]:
    """Every hero death (`SUnitDiedEvent`), as `{battletag, team, atSeconds}`
    -- the timeline data the Coach tab's `outnumberedFights`/`staggeredDeaths`/
    `firstDeath` pillars need (see apps/web/app/types/coach.ts's
    `MatchTimelineDeath`). Non-hero unit deaths (minions, mercs, structures --
    these fire the same event) are silently skipped: their tag never appears
    in `hero_unit_tags`. `atSeconds` is measured from `gates_open_loop`, the
    same reference point `durationSeconds` below uses, so it lines up with
    the match clock the UI already shows.

    Two additional, independently-gated enrichments (see
    tasks/epic-10-analyse-spatiale.md Livrable 1):

    - `x`/`y` (normalized `[0,1]` position of the death), with `layer` set
      alongside them: only added when `calibrations` is given (the map has a
      spatial calibration) *and* the dying hero has a position sample at or
      before the death -- taken from `SUnitPositionsEvent` via
      `_normalized_position_samples_by_toon` (`SUnitDiedEvent` is not
      assumed to carry its own position; deriving it from the position
      stream avoids stacking a second unconfirmed field hypothesis on top of
      the first).
    - `killers`/`killType`: independent of `calibrations` -- from
      `SUnitDiedEvent`'s **hypothesized** `m_killerPlayerId` field (an
      optional tracker PlayerID). UNCONFIRMED: no real replay was available
      to verify this field name/shape (same caveat as
      `_iter_unit_positions`). Resolves to `killType="hero"` +
      `killers=[battletag]` when it names a player in this match, else
      `killType="other"` with `killers=[]` -- a kill by a minion, a
      structure, terrain (lava/void), or an unrecognized/absent field are
      all indistinguishable from each other without further unconfirmed
      fields, so they're deliberately not split further (see
      `killTypeSchema` in shared-types).
    """
    samples_by_toon = (
        _normalized_position_samples_by_toon(tracker_events, tracker_id_to_toon, calibrations) if calibrations else {}
    )

    deaths: list[dict[str, Any]] = []
    for event in tracker_events:
        if event.get("_event") != _UNIT_DIED_EVENT:
            continue
        toon_handle = hero_unit_tags.get((event["m_unitTagIndex"], event["m_unitTagRecycle"]))
        player = players.get(toon_handle) if toon_handle else None
        if player is None:
            continue

        death: dict[str, Any] = {
            "battletag": player["battletag"],
            "team": player["team"],
            "atSeconds": max(0, round((event["_gameloop"] - gates_open_loop) / _GAMELOOPS_PER_SECOND)),
        }

        toon_samples = samples_by_toon.get(toon_handle) if toon_handle else None
        if toon_samples:
            position = _position_at_or_before(toon_samples, event["_gameloop"])
            if position is not None:
                death["layer"], death["x"], death["y"] = position

        killer_tracker_id = event.get("m_killerPlayerId")
        killer_toon = tracker_id_to_toon.get(killer_tracker_id) if killer_tracker_id is not None else None
        killer_player = players.get(killer_toon) if killer_toon else None
        if killer_player is not None:
            death["killers"] = [killer_player["battletag"]]
            death["killType"] = "hero"
        else:
            death["killers"] = []
            death["killType"] = "other"

        deaths.append(death)
    return deaths


# The real `m_unitTypeName` values HotS writes for destructible buildings,
# confirmed against real replays (see this table's history: the previous
# entries -- "TownFort"/"TownKeep"/"TownTownCore" -- were a guess that matched
# nothing, so every structure was silently dropped). `TownWall*` segments are
# deliberately absent: they are destroyed incidentally (~9 per match) and the
# chronology has no meaningful label for them.
_STRUCTURE_UNIT_TYPE_NAME_PREFIXES: dict[str, str] = {
    "TownTownHall": "bastion",  # Fort (L2) and Keep (L3) alike
    "KingsCore": "core",
    "TownTownCore": "core",
    "TownCannonTower": "tower",
    "TownGate": "gate",
}

# The owning side of a structure, as HotS tags it. Measured on 32 real replays:
# structure `SUnitBornEvent`s only ever carry 11 or 12 (1094 / 1095
# occurrences) and all 56 cores land on the expected side. Neither id is a
# player tracker id, which is exactly why the player-id lookup below never
# resolved a single structure -- see `_structure_unit_teams_by_tag`.
_STRUCTURE_TEAM_BY_CONTROL_ID: dict[int, int] = {11: 0, 12: 1}


def _structure_type_from_unit_type_name(unit_type_name: str) -> str | None:
    """Resolves a fort/keep/wall/core `structureType` from
    `SUnitBornEvent`/`SUnitDiedEvent`'s `m_unitTypeName`, prefix-matched
    against `_STRUCTURE_UNIT_TYPE_NAME_PREFIXES`.

    Confirmed against real replays: the table above lists the actual unit
    type names, and non-structure units (heroes, minions, moonwells, merc
    beacons, `TownWall*` segments) deliberately return None.
    """
    for prefix, structure_type in _STRUCTURE_UNIT_TYPE_NAME_PREFIXES.items():
        if unit_type_name.startswith(prefix):
            return structure_type
    return None


def _structure_unit_teams_by_tag(
    tracker_events: list[dict], tracker_id_to_toon: dict[int, str], players: dict[str, dict[str, Any]]
) -> dict[tuple[int, int], tuple[str, int]]:
    """Every structure unit's `(m_unitTagIndex, m_unitTagRecycle)` tag ->
    `(structureType, owning team)`, from `SUnitBornEvent` -- same tag
    convention `_hero_unit_tags_by_toon` relies on for heroes.

    The owning team comes from `_STRUCTURE_TEAM_BY_CONTROL_ID`: real
    structures are tagged 11 (team 0) or 12 (team 1), never with a player
    tracker id. The player-id path is kept as a fallback for a replay shape
    that did use one. A structure whose control id resolves to neither is
    simply never added here, so `_extract_structure_events` skips its
    destruction rather than guessing a team.
    """
    tags: dict[tuple[int, int], tuple[str, int]] = {}
    for event in tracker_events:
        if event.get("_event") != _UNIT_BORN_EVENT:
            continue
        structure_type = _structure_type_from_unit_type_name(_s(event["m_unitTypeName"]))
        if structure_type is None:
            continue
        control_id = event.get("m_controlPlayerId")
        team = _STRUCTURE_TEAM_BY_CONTROL_ID.get(control_id)
        if team is None:
            toon_handle = tracker_id_to_toon.get(control_id)
            player = players.get(toon_handle) if toon_handle else None
            if player is None:
                continue
            team = player["team"]
        tags[(event["m_unitTagIndex"], event["m_unitTagRecycle"])] = (structure_type, team)
    return tags


def _extract_structure_events(
    tracker_events: list[dict],
    tracker_id_to_toon: dict[int, str],
    players: dict[str, dict[str, Any]],
    gates_open_loop: int,
) -> list[dict[str, Any]]:
    """Every core/bastion/tower/gate destruction (`SUnitDiedEvent` on a
    structure unit, resolved via `_structure_unit_teams_by_tag`), as
    `{team, atSeconds, structureType}` -- an anchor point for the Pro
    Comparison View's event-anchored heatmap slices (e.g. "show presence
    density in the window right after this fort fell", see
    `useHeatmapSync.ts`). `team` is the *owning* team, i.e. the side that
    lost the structure.

    Best-effort: a structure whose tag never resolved a team (see
    `_structure_unit_teams_by_tag`'s own caveat) is silently absent from
    the result, same "skip rather than guess" posture `_extract_deaths`
    already takes for non-hero unit deaths.
    """
    structure_tags = _structure_unit_teams_by_tag(tracker_events, tracker_id_to_toon, players)
    if not structure_tags:
        return []

    events: list[dict[str, Any]] = []
    for event in tracker_events:
        if event.get("_event") != _UNIT_DIED_EVENT:
            continue
        structure = structure_tags.get((event["m_unitTagIndex"], event["m_unitTagRecycle"]))
        if structure is None:
            continue
        structure_type, team = structure
        events.append(
            {
                "team": team,
                "atSeconds": max(0, round((event["_gameloop"] - gates_open_loop) / _GAMELOOPS_PER_SECOND)),
                "structureType": structure_type,
            }
        )
    return events


def _extract_level_snapshots(
    tracker_events: list[dict],
    tracker_id_to_toon: dict[int, str],
    players: dict[str, dict[str, Any]],
    gates_open_loop: int,
) -> list[dict[str, Any]]:
    """Every level-up, as `{battletag, atSeconds, level}` -- the Coach tab's
    `talentDelay` pillar needs this to compare each side's talent tier over
    time (see `MatchTimelineLevelSnapshot`).

    Sourced from the `SStatGameEvent` named `"LevelUp"` (the same
    `m_eventName`-dispatched mechanism as `GatesOpen`/`EndOfGameTalentChoices`
    above): `m_intData[0]` is the tracker PlayerID, `m_intData[1]` the new
    level. HotS levels are shared team-wide, so a single team level-up fires
    one of these per player on that team (5 events, not 1) -- cross-checked
    against the `ebshimizu/stats-of-the-storm` replay format reference, the
    same style of community documentation `hots-parser` draws from elsewhere
    in this file.
    """
    snapshots: list[dict[str, Any]] = []
    for event in tracker_events:
        if event.get("_event") != "NNet.Replay.Tracker.SStatGameEvent":
            continue
        if _s(event["m_eventName"]) != "LevelUp":
            continue
        tracker_id = event["m_intData"][0]["m_value"]
        level = event["m_intData"][1]["m_value"]
        toon_handle = tracker_id_to_toon.get(tracker_id)
        player = players.get(toon_handle) if toon_handle else None
        if player is None:
            continue
        snapshots.append(
            {
                "battletag": player["battletag"],
                "atSeconds": max(0, round((event["_gameloop"] - gates_open_loop) / _GAMELOOPS_PER_SECOND)),
                "level": level,
            }
        )
    return snapshots


_STAT_GAME_EVENT = "NNet.Replay.Tracker.SStatGameEvent"


def _objective_data_value(event: dict[str, Any], field: str, key: str) -> Any | None:
    """One m_intData/m_fixedData/m_stringData entry's value by key, or None
    when the event doesn't carry it."""
    for entry in event.get(field) or []:
        if _s(entry.get("m_key")) == key:
            return entry.get("m_value")
    return None


def _objective_team(spec: dict[str, Any], event: dict[str, Any]) -> tuple[bool, int | None]:
    """(keep, team) for one objective event's declared team source.

    A spec with no team source is always kept with team=None. A spec with one
    is dropped (keep=False) when the key is missing or the decoded value isn't
    a real side -- skip rather than guess, the same posture _extract_deaths
    takes for non-hero deaths.
    """
    source = spec.get("team")
    if source is None:
        return True, None
    encoding, key = source
    raw = _objective_data_value(event, "m_fixedData" if encoding == "fixed" else "m_intData", key)
    if raw is None:
        return False, None
    side = (raw // 4096 if encoding == "fixed" else raw) - 1
    if side not in (0, 1):
        return False, None
    return True, side


def _extract_objective_events(tracker_events: list[dict], gates_open_loop: int) -> list[dict[str, Any]]:
    """Allowlisted SStatGameEvents -- mercenary camps and map objectives -- as
    {kind, team, atSeconds, detail} (see constants.OBJECTIVE_EVENT_SPECS and
    PARSER_VERSION 1.15).

    atSeconds uses the same gates-open reference as _extract_deaths. An
    m_eventName outside the allowlist, or a declared team that can't be
    resolved to 0/1, produces nothing.
    """
    events: list[dict[str, Any]] = []
    for event in tracker_events:
        if event.get("_event") != _STAT_GAME_EVENT:
            continue
        spec = constants.OBJECTIVE_EVENT_SPECS.get(_s(event.get("m_eventName")))
        if spec is None:
            continue
        keep, team = _objective_team(spec, event)
        if not keep:
            continue
        detail_key = spec.get("detail")
        detail = _objective_data_value(event, "m_stringData", detail_key) if detail_key else None
        events.append(
            {
                "kind": spec["kind"],
                "team": team,
                "atSeconds": max(0, round((event["_gameloop"] - gates_open_loop) / _GAMELOOPS_PER_SECOND)),
                "detail": _s(detail) if isinstance(detail, bytes) else detail,
            }
        )
    return events


_UNIT_POSITIONS_EVENT = "NNet.Replay.Tracker.SUnitPositionsEvent"


def _iter_unit_positions(tracker_events: list[dict]) -> Iterator[tuple[int, int, float, float]]:
    """Yields `(gameloop, unit_tag_index, x, y)` for every position sample in
    `SUnitPositionsEvent`.

    UNCONFIRMED FIELD SHAPE: no `.StormReplay` fixture or working
    `heroprotocol` install was available while writing this (see
    tasks/epic-10-analyse-spatiale.md's "Points à valider empiriquement").
    This follows the structure documented by community parsers
    (`Heroes.ReplayParser`'s `UnitPositionsEvent`, `hots-parser`'s tracker
    event handling, both already cross-referenced elsewhere in this module):
    `m_items` is a flat list of ints in groups of 3 -- a unit tag index
    (delta-encoded: the first entry in the event is relative to
    `m_firstUnitIndex`, every later one relative to the previous unit's
    index within the *same* event), then that unit's `x`, `y` at this
    gameloop. Must be validated against a real replay before this is trusted
    for anything beyond the calibration tool's raw sample collection.
    """
    for event in tracker_events:
        if event.get("_event") != _UNIT_POSITIONS_EVENT:
            continue
        items = event.get("m_items") or []
        gameloop = event["_gameloop"]
        tag_index = event.get("m_firstUnitIndex", 0)
        for i in range(0, len(items) - len(items) % 3, 3):
            tag_index += items[i]
            yield gameloop, tag_index, float(items[i + 1]), float(items[i + 2])


def _hero_unit_tags_by_index(tracker_events: list[dict], tracker_id_to_toon: dict[int, str]) -> dict[int, str]:
    """Like `_hero_unit_tags_by_toon` above, but keyed by `m_unitTagIndex`
    alone, without `m_unitTagRecycle`: `SUnitPositionsEvent` samples are only
    confirmed (per the community parsers `_iter_unit_positions` follows) to
    carry a tag index, not a recycle counter. Safe under the same assumption
    `_hero_unit_tags_by_toon` already relies on -- a hero unit keeps one tag
    index for the whole match, no reallocation on respawn.
    """
    tags: dict[int, str] = {}
    for event in tracker_events:
        if event.get("_event") != _UNIT_BORN_EVENT:
            continue
        if _hero_from_unit_type_name(_s(event["m_unitTypeName"])) is None:
            continue
        toon_handle = tracker_id_to_toon.get(event.get("m_controlPlayerId"))
        if toon_handle is None:
            continue
        tags[event["m_unitTagIndex"]] = toon_handle
    return tags


def _collect_calibration_samples(
    tracker_events: list[dict],
    tracker_id_to_toon: dict[int, str],
    players: dict[str, dict[str, Any]],
    target_count: int = constants.CALIBRATION_SAMPLE_TARGET,
) -> list[dict[str, Any]]:
    """Raw (unnormalized) *hero* positions for the admin calibration tool --
    two kinds, both team-tagged so the tool can color-code them:

    - `kind: "spawn"`: each hero's *earliest* recorded position, one per
      tag. Since a hero unit is born (and starts getting position samples)
      as soon as the loading screen ends -- well before `GatesOpen` --
      this lands during the pre-game staging phase where all 10 heroes
      stand lined up at their team's spawn, not "position at second 0"
      (which is already mid-preparation-countdown movement). Exactly 10
      points on a normal match, a strong, easy-to-eyeball calibration
      anchor (two straight 5-hero lines) alongside the scatter cloud below.
    - `kind: "scatter"`: an evenly-strided subsample of every other
      position, spread across the whole match rather than front-loaded,
      since a calibration admin needs points from every part of the map,
      not just wherever the laning phase happened to be (see
      tasks/epic-10-analyse-spatiale.md).

    Returns `[]` if the replay has no `SUnitPositionsEvent` at all (older
    build -- not an error, see `build_payload`'s known/unknown-map branch).

    Filtered to hero units via `_hero_unit_tags_by_index`, same as
    `_normalized_position_samples_by_toon` already does for the real
    heatmap: `SUnitPositionsEvent` reports every trackable unit's position,
    not just heroes (minions, structures, mercenary camps, altars, ...).
    Before this filter existed, those non-hero points fed straight into the
    admin calibration tool's `autoFitBounds()` (apps/web/app/pages/admin/
    calibrate.vue), which does a naive min/max over the raw cloud -- one
    outlier (e.g. a structure or altar far from the actual playable
    footprint) was enough to badly stretch the saved world bounds, observed
    (2026-08) on Towers of Doom's altar/structure layout.
    """
    hero_tags = _hero_unit_tags_by_index(tracker_events, tracker_id_to_toon)
    all_samples = [
        (gameloop, tag_index, x, y)
        for gameloop, tag_index, x, y in _iter_unit_positions(tracker_events)
        if tag_index in hero_tags
    ]
    if not all_samples:
        return []

    def team_for_tag(tag_index: int) -> int | None:
        toon_handle = hero_tags.get(tag_index)
        player = players.get(toon_handle) if toon_handle else None
        return player["team"] if player else None

    earliest_by_tag: dict[int, tuple[int, float, float]] = {}
    for gameloop, tag_index, x, y in all_samples:
        current = earliest_by_tag.get(tag_index)
        if current is None or gameloop < current[0]:
            earliest_by_tag[tag_index] = (gameloop, x, y)
    spawn_points = [
        {"x": x, "y": y, "kind": "spawn", "team": team_for_tag(tag_index)}
        for tag_index, (_, x, y) in earliest_by_tag.items()
    ]

    scatter_source = [(tag_index, x, y) for _, tag_index, x, y in all_samples]
    if len(scatter_source) > target_count:
        step = len(scatter_source) / target_count
        scatter_source = [scatter_source[int(i * step)] for i in range(target_count)]
    scatter_points = [
        {"x": x, "y": y, "kind": "scatter", "team": team_for_tag(tag_index)} for tag_index, x, y in scatter_source
    ]

    return spawn_points + scatter_points


def _normalized_position_samples_by_toon(
    tracker_events: list[dict],
    tracker_id_to_toon: dict[int, str],
    calibrations: dict[str, dict[str, float]],
) -> dict[str, list[tuple[int, str | None, float, float]]]:
    """Every `SUnitPositionsEvent` sample for a hero unit, normalized against
    whichever of `calibrations`' layers' world bounds contains it, into
    `[0,1]`, grouped by toon handle and sorted chronologically by gameloop.
    `calibrations` is one map's per-layer bounds dict (layer key -> `{minX,
    maxX, minY, maxY}`, `""` meaning the map's default/only level -- see
    apps/api/src/lib/spatial-layer.ts's DEFAULT_LAYER_KEY). Every valid
    layer's bounds is checked (sorted key order is only for determinism, not
    a first-match shortcut); a point inside exactly one layer's bounds is
    tagged with that layer, while a point inside zero *or more than one*
    layer's bounds is dropped (an off-map position, an overlapping-bounds
    ambiguity the "layers are disjoint" assumption below doesn't actually
    hold for, or a still-imprecise calibration -- none of these should
    corrupt a grid cell index by guessing). Assumes each layer's bounds are
    disjoint (see this plan's Global Constraints / tasks/epic-10-analyse-
    spatiale.md section 4's "à trancher empiriquement" note -- UNCONFIRMED
    against a real multi-layer replay); the zero-or-more-than-one-match drop
    above is this function's only runtime safety net if that assumption
    turns out false for a real map, so a violation is silently excluded
    rather than silently mis-attributed.

    A per-map-dict entry that isn't itself a valid `{minX, maxX, minY,
    maxY}` bounds dict (e.g. a stale pre-migration local cache, or a
    pre-Task-8 API response still returning the old flat single-layer shape
    directly instead of nesting it under a layer key) is skipped rather than
    raising -- same "invalid layer, not a crash" posture as a degenerate
    (zero-width/height) bounding box.

    Shared by `_extract_spatial` (the presence grid) and `_extract_deaths`
    (each death's approximate position, looked up via
    `_position_at_or_before`) so both agree on exactly the same normalized
    positions and layer assignment. Returns `{}` if no layer's bounds are
    valid (can't happen from the calibration tool's own validation, guarded
    here since this function has no other way to signal it back).
    """
    layers = sorted(
        (key, b)
        for key, b in calibrations.items()
        # Defensively tolerant of a malformed/old-shape entry (e.g. a stale
        # pre-migration local cache, or a pre-Task-8 API response still
        # returning the old flat `{minX, maxX, minY, maxY, updatedAt}` shape
        # directly instead of nesting it under a layer key): `b` must itself
        # be a per-layer bounds dict with all 4 numeric bounds before it's
        # even eligible for the degenerate-box check below. Without this, a
        # malformed entry raises a raw `TypeError` here that gets swallowed
        # into a misleading generic `ReplayParseError` for every replay on
        # that map, instead of just being skipped like any other invalid
        # layer.
        if isinstance(b, dict)
        and all(isinstance(b.get(field), (int, float)) for field in ("minX", "maxX", "minY", "maxY"))
        and b["maxX"] > b["minX"]
        and b["maxY"] > b["minY"]
    )
    if not layers:
        return {}

    hero_tags = _hero_unit_tags_by_index(tracker_events, tracker_id_to_toon)
    samples: dict[str, list[tuple[int, str | None, float, float]]] = {}
    for gameloop, tag_index, x, y in _iter_unit_positions(tracker_events):
        toon_handle = hero_tags.get(tag_index)
        if toon_handle is None:
            continue
        # Every layer whose bounds contain the point, not just the first
        # (sorted-key-order) match: a point inside more than one layer's
        # bounds means the "layers are disjoint" assumption above doesn't
        # hold for this pair, and there's no principled way to pick a
        # winner -- silently attributing it to whichever layer happens to
        # sort first would corrupt that layer's grid instead of surfacing
        # the violated assumption. Dropped the same as a zero-match (an
        # off-map point), not attributed to any layer.
        matched: list[tuple[str | None, float, float]] = []
        for layer_key, b in layers:
            xn = (x - b["minX"]) / (b["maxX"] - b["minX"])
            yn = (y - b["minY"]) / (b["maxY"] - b["minY"])
            if 0.0 <= xn <= 1.0 and 0.0 <= yn <= 1.0:
                matched.append((layer_key or None, xn, yn))
        if len(matched) != 1:
            continue
        layer, xn, yn = matched[0]
        samples.setdefault(toon_handle, []).append((gameloop, layer, xn, yn))

    for toon_samples in samples.values():
        toon_samples.sort(key=lambda sample: sample[0])
    return samples


def _position_at_or_before(
    samples: list[tuple[int, str | None, float, float]], gameloop: int
) -> tuple[str | None, float, float] | None:
    """Latest `(layer, x, y)` in `samples` (sorted by gameloop, see
    `_normalized_position_samples_by_toon`) at or before `gameloop`, or
    `None` if every sample is after it (e.g. the hero died before its first
    position sample)."""
    idx = bisect.bisect_right(samples, gameloop, key=lambda sample: sample[0]) - 1
    if idx < 0:
        return None
    _, layer, xn, yn = samples[idx]
    return layer, xn, yn


def _distribute_segment_across_cells(
    xn0: float, yn0: float, xn1: float, yn1: float, cols: int, rows: int
) -> dict[int, float]:
    """Approximates a Bresenham/DDA line walk between two normalized `[0,1]`
    positions by supersampling the segment at a resolution proportional to
    the number of cells it could cross, returning each crossed cell's share
    of the segment (fractions summing to ~1.0). Simpler to get right than an
    exact integer-grid DDA adapted to floating-point normalized coordinates,
    at the cost of a little redundant sampling near cell boundaries --
    immaterial here since the result only feeds a seconds-per-cell tally,
    not a rendered line (see `_presence_seconds_by_cell`).
    """
    col0 = min(cols - 1, max(0, int(xn0 * cols)))
    row0 = min(rows - 1, max(0, int(yn0 * rows)))
    col1 = min(cols - 1, max(0, int(xn1 * cols)))
    row1 = min(rows - 1, max(0, int(yn1 * rows)))
    if col0 == col1 and row0 == row1:
        return {row0 * cols + col0: 1.0}

    steps = max(1, round(math.hypot(col1 - col0, row1 - row0) * 2))
    shares: dict[int, float] = {}
    share = 1.0 / (steps + 1)
    for i in range(steps + 1):
        t = i / steps
        xn = xn0 + (xn1 - xn0) * t
        yn = yn0 + (yn1 - yn0) * t
        col = min(cols - 1, max(0, int(xn * cols)))
        row = min(rows - 1, max(0, int(yn * rows)))
        cell_index = row * cols + col
        shares[cell_index] = shares.get(cell_index, 0.0) + share
    return shares


def _presence_seconds_by_cell(samples: list[tuple[int, float, float]], cols: int, rows: int) -> dict[int, float]:
    """Seconds spent in each grid cell across one hero's `samples` (sorted,
    normalized -- see `_normalized_position_samples_by_toon`), interpolating
    between consecutive samples via `_distribute_segment_across_cells`
    rather than crediting only the arrival cell -- otherwise a fast-moving
    hero's heatmap would look "dotted" (gaps at whatever cells were crossed
    but never sampled directly in), per epic-10 section 1.

    A gap whose implied speed exceeds `constants.SPATIAL_MAX_INTERPOLATION_SPEED_NORMALIZED`
    is treated as a discontinuity (Blink/Dash/Warp through terrain the hero
    never actually walked) and dropped entirely -- not interpolated, and not
    credited to either endpoint either, since we genuinely don't know where
    the hero was during that gap (see epic-10 section 1's "seuil de
    téléportation").
    """
    cells: dict[int, float] = {}
    for (prev_loop, prev_xn, prev_yn), (loop, xn, yn) in zip(samples, samples[1:]):
        elapsed = (loop - prev_loop) / _GAMELOOPS_PER_SECOND
        if elapsed <= 0:
            continue
        distance = math.hypot(xn - prev_xn, yn - prev_yn)
        if distance / elapsed > constants.SPATIAL_MAX_INTERPOLATION_SPEED_NORMALIZED:
            continue
        for cell_index, share in _distribute_segment_across_cells(prev_xn, prev_yn, xn, yn, cols, rows).items():
            cells[cell_index] = cells.get(cell_index, 0.0) + elapsed * share
    return cells


def _extract_spatial(
    tracker_events: list[dict],
    tracker_id_to_toon: dict[int, str],
    players: dict[str, dict[str, Any]],
    calibrations: dict[str, dict[str, float]],
) -> dict[str, Any] | None:
    """Builds the `spatial.presence[]` block: a sparse per-(hero, layer) grid
    of seconds spent in each cell, normalized against whichever of
    `calibrations`' layers contains each sample and interpolated between
    same-layer samples (see `_presence_seconds_by_cell`) --
    tasks/epic-10-analyse-spatiale.md Livrable 1. A hero present on more than
    one layer gets one `presence[]` entry per layer, matching that spec's "un
    objet par héros... par niveau si map multi-niveaux". Returns `None` if
    the replay has no `SUnitPositionsEvent` at all, or if no layer in
    `calibrations` is valid.
    """
    cols, rows = constants.SPATIAL_GRID_COLS, constants.SPATIAL_GRID_ROWS
    samples_by_toon = _normalized_position_samples_by_toon(tracker_events, tracker_id_to_toon, calibrations)
    if not samples_by_toon:
        return None

    presence = []
    for toon_handle, samples in samples_by_toon.items():
        if toon_handle not in players:
            continue
        player = players[toon_handle]
        samples_by_layer: dict[str | None, list[tuple[int, float, float]]] = {}
        for gameloop, layer, xn, yn in samples:
            samples_by_layer.setdefault(layer, []).append((gameloop, xn, yn))
        for layer, layer_samples in samples_by_layer.items():
            cells = _presence_seconds_by_cell(layer_samples, cols, rows)
            if not cells:
                continue
            cell_indices = sorted(cells)
            presence.append(
                {
                    "battletag": player["battletag"],
                    "heroId": player["heroId"],
                    "layer": layer,
                    "cellIndex": cell_indices,
                    # 2 decimals, not 1: interpolation can spread one gap's
                    # elapsed time across a hundred-plus cells, so a per-cell
                    # share is often well under 0.1s -- rounding to a single
                    # decimal there would systematically round many small shares
                    # up, inflating the total by a meaningful margin summed
                    # across that many cells (confirmed by a failing test with
                    # ~15% drift). 2 decimals shrinks that quantization error by
                    # roughly 10x for a negligible payload cost.
                    "secondsInCell": [round(cells[idx], 2) for idx in cell_indices],
                }
            )

    if not presence:
        return None

    result: dict[str, Any] = {
        "schemaVersion": constants.SPATIAL_SCHEMA_VERSION,
        "grid": {"cols": cols, "rows": rows},
        "presence": presence,
    }
    calibrated_at = _latest_calibration_timestamp(calibrations)
    if calibrated_at is not None:
        result["calibratedAt"] = calibrated_at
    return result


def _latest_calibration_timestamp(calibrations: dict[str, dict[str, float]]) -> str | None:
    """Max `updatedAt` across every layer in one map's calibrations dict (see
    `api_client.fetch_calibrations`'s docstring for the dict shape), used as
    `spatial.calibratedAt` so replay-upsert.service.ts can tell a re-upload
    normalized against a newer calibration apart from a same-calibration
    re-send -- see PARSER_VERSION 1.18's changelog entry. Returns None if no
    layer has an `updatedAt` (shouldn't happen for a real API response, but
    a layer dict built by a test fixture may omit it)."""
    timestamps: list[dt.datetime] = []
    for layer_bounds in calibrations.values():
        raw = layer_bounds.get("updatedAt")
        if not raw:
            continue
        try:
            timestamps.append(dt.datetime.fromisoformat(str(raw).replace("Z", "+00:00")))
        except ValueError:
            continue
    if not timestamps:
        return None
    return max(timestamps).isoformat().replace("+00:00", "Z")


def _extract_trajectories(
    tracker_events: list[dict],
    tracker_id_to_toon: dict[int, str],
    players: dict[str, dict[str, Any]],
    calibrations: dict[str, dict[str, float]],
    gates_open_loop: int,
) -> list[dict[str, Any]]:
    """Builds `spatial.trajectories[]`: a downsampled, per-hero path that
    keeps each sample's own timestamp -- `{atSeconds[], x[], y[]}`, same
    structure-of-arrays convention as `spatial.presence[]`.

    This is deliberately a *separate* block from `spatial.presence[]`, not
    a replacement: the presence grid collapses every sample into a
    match-long aggregate (cheap, great for "where did this hero spend
    time overall"), which is exactly why it has no timestamp left to slice
    by. The Pro Comparison View needs literal rotation paths and
    time/event-windowed heatmaps, which need each point's own `atSeconds`
    -- hence this parallel, timestamped path per hero (see
    `apps/web/app/composables/useHeatmapSync.ts`). One entry per (hero,
    layer) touched, same split as `_extract_spatial`.

    Downsampled to one point per `constants.SPATIAL_TRAJECTORY_SAMPLE_INTERVAL_SECONDS`
    of elapsed match time, independently per hero: macro-strategic rotation
    analysis doesn't need sub-second resolution, and keeps payload size
    bounded (a 30-minute game x 10 heroes at the default 2s interval is
    ~9k points total).
    """
    samples_by_toon = _normalized_position_samples_by_toon(tracker_events, tracker_id_to_toon, calibrations)
    if not samples_by_toon:
        return []

    interval_loops = constants.SPATIAL_TRAJECTORY_SAMPLE_INTERVAL_SECONDS * _GAMELOOPS_PER_SECOND
    trajectories: list[dict[str, Any]] = []
    for toon_handle, samples in samples_by_toon.items():
        if toon_handle not in players:
            continue
        player = players[toon_handle]
        samples_by_layer: dict[str | None, list[tuple[int, float, float]]] = {}
        for gameloop, layer, xn, yn in samples:
            samples_by_layer.setdefault(layer, []).append((gameloop, xn, yn))
        for layer, layer_samples in samples_by_layer.items():
            at_seconds: list[int] = []
            xs: list[float] = []
            ys: list[float] = []
            next_loop: float | None = None
            for loop, xn, yn in layer_samples:
                if next_loop is not None and loop < next_loop:
                    continue
                at_seconds.append(max(0, round((loop - gates_open_loop) / _GAMELOOPS_PER_SECOND)))
                xs.append(round(xn, 4))
                ys.append(round(yn, 4))
                next_loop = loop + interval_loops
            if not at_seconds:
                continue
            trajectories.append(
                {
                    "battletag": player["battletag"],
                    "heroId": player["heroId"],
                    "layer": layer,
                    "atSeconds": at_seconds,
                    "x": xs,
                    "y": ys,
                }
            )
    return trajectories


def _attribute_scope_by_player_list_index(attributes_events: dict, player_count: int) -> dict[int, int]:
    """Maps each `m_playerList` position (1-based) to its matching
    `replay.attributes.events` scope id.

    `replay.attributes.events` scopes are numbered 1..N in *lobby slot*
    order -- including any slot left empty ("open") in an under-filled
    lobby -- which is SC2-lobby-heritage numbering, a genuinely different
    address space from the tracker "PlayerID" that `PlayerInit` tracker
    events use (confirmed against Heroes.ReplayParser's `ApplyAttributes`,
    the parser behind HeroesProfile.com's ingestion pipeline: its own
    comment there is explicit that this "PlayerID... does not seem to
    match any existing player array" other than `m_playerList`, adjusted
    for open slots). Scope N only equals `m_playerList` position N once
    "open" slots are skipped, tracked here via `PlayerTypeAttribute` (id
    500, one of "comp"/"humn"/"open" per scope).

    Using the tracker PlayerID as a stand-in for this (the previous
    approach, matching `hots-parser`'s own JS implementation) happens to
    coincide for *most* games, since both numberings are usually assigned
    in the same slot order -- but not reliably, which silently attributed
    one player's hero to a different player in the same match while
    leaving every other tracker-event-sourced field (talents, stats, win
    result) correct, since those stay entirely within the tracker
    numbering and never cross into this one.
    """
    scopes = attributes_events.get("scopes", {})
    player_types: dict[int, str] = {}
    for scope, attrs in scopes.items():
        entries = attrs.get(_PLAYER_TYPE_ATTRIBUTE_ID)
        if entries:
            player_types[scope] = _s(entries[0]["value"]).strip("\x00").lower()

    if not player_types:
        # No `PlayerTypeAttribute` data at all (very old replay build) --
        # assume a fully-filled lobby, where scope N already equals
        # `m_playerList` position N with no "open" slots to skip.
        return {i: i for i in range(1, player_count + 1)}

    open_slots = 0
    index_to_scope: dict[int, int] = {}
    for scope in sorted(player_types):
        if player_types[scope] == "open":
            open_slots += 1
            continue
        index_to_scope[scope - open_slots] = scope
    return index_to_scope


def _has_computer_player_attribute(attributes_events: dict) -> bool:
    """True if any lobby slot's `PlayerTypeAttribute` (id 500, see
    `_attribute_scope_by_player_list_index`) is `"comp"` -- a second,
    independent AI-detection signal from `build_payload`'s tracker-based
    `PlayerInit` "Computer" check.

    Needed because that tracker-based check only ever sees bots that fire
    their own `PlayerInit` tracker event -- true for a matchmade/custom
    "vs AI" lobby, but not for every bot-populated game: replays from
    "Bac à sable" (Sandbox/practice) have been observed where the bot
    slot's display name comes through as a generic placeholder ("Joueur 2",
    "Joueur\xa06") and hero/battletag resolution fails for it downstream
    (`build_payload`'s "Could not determine hero"/"Could not resolve
    battletag" `ReplayParseError`s below) without a `PlayerInit` "Computer"
    event ever having been seen for it. `PlayerTypeAttribute` -- read from
    `replay.attributes.events`, a completely different stream from the
    tracker events the other check reads -- still flags these slots
    correctly, since it's set for every lobby slot regardless of whether
    that slot ever produces its own tracker events.
    """
    for attrs in attributes_events.get("scopes", {}).values():
        entries = attrs.get(_PLAYER_TYPE_ATTRIBUTE_ID)
        if entries and _s(entries[0]["value"]).strip("\x00").lower() == "comp":
            return True
    return False


# Below this, a real "everyone's stats are still 0" is plausible (game
# abandoned/disconnected moments after loading in) -- not just a decoder
# failure. See `_score_event_looks_corrupt`.
_MIN_DURATION_FOR_ZERO_SCORE_CHECK_SECONDS = 180


def _score_event_looks_corrupt(players: dict[str, dict[str, Any]], duration_seconds: int) -> bool:
    """True if every player's `REQUIRED_SCORE_FIELDS` is 0 -- see the
    `ReplayParseError` this gates in `build_payload` for why that's
    essentially impossible in a real, concluded, non-trivial-length match."""
    if duration_seconds < _MIN_DURATION_FOR_ZERO_SCORE_CHECK_SECONDS:
        return False
    return all(
        all(player["stats"].get(field, 0) == 0 for field in constants.REQUIRED_SCORE_FIELDS)
        for player in players.values()
    )


def _reconcile_score_event_slots(
    instance_list: list[dict], tracker_id_to_toon: dict[int, str]
) -> dict[int, int]:
    """Finds a specific, unambiguous `m_values` mismatch: one tracker id
    with no data in *any* field, and one populated slot outside
    `tracker_id_to_toon`'s range -- see `PARSER_VERSION` 1.14's changelog
    entry for the real match this was found on. Returns `{orphan_index:
    real_tracker_index}` to substitute in `_apply_score_event`'s lookup;
    empty if the mismatch isn't this exact 1-to-1 shape, since guessing at
    anything more ambiguous risks attributing a stranger's stats to the
    wrong player instead of just losing one match.
    """
    has_data: set[int] = set()
    for instance in instance_list:
        for real_index, values in enumerate(instance["m_values"], start=1):
            if values:
                has_data.add(real_index)

    empty_known_players = [real_index for real_index in tracker_id_to_toon if real_index not in has_data]
    orphan_slots = [real_index for real_index in has_data if real_index not in tracker_id_to_toon]
    if len(empty_known_players) == 1 and len(orphan_slots) == 1:
        return {orphan_slots[0]: empty_known_players[0]}
    return {}


def _apply_score_event(tracker_events: list[dict], tracker_id_to_toon: dict[int, str], players: dict) -> None:
    # A replay can hold *several* `SScoreResultEvent`s, not just one at the
    # end: the game also emits mid-match snapshots (as early as a few seconds
    # in, where every value is still its baseline 0). Only the last one in
    # the (chronological) tracker stream is the final score screen. This
    # used to `break` after the *first* one -- see PARSER_VERSION 1.20's
    # changelog entry for what that did.
    score_events = [e for e in tracker_events if e.get("_event") == "NNet.Replay.Tracker.SScoreResultEvent"]
    for event in score_events[-1:]:
        slot_aliases = _reconcile_score_event_slots(event["m_instanceList"], tracker_id_to_toon)
        for instance in event["m_instanceList"]:
            # Every stat the tracker reports is forwarded (generically
            # camelCased), not just the ones the API currently reads -- see
            # constants.stat_field_name's docstring.
            field = constants.stat_field_name(_s(instance["m_name"]))
            # `m_values` is positional: slot i (1-indexed, matching the
            # tracker ids `tracker_id_to_toon` is keyed by) is this stat's
            # history for player i, an *empty* list when that player never
            # touched this stat at all (e.g. a healer's SiegeDamage) --
            # not just when the slot is a bot/open lobby seat with no real
            # player behind it. Skipping empty slots without still
            # advancing the position (the previous approach, `real_index`
            # incremented only on a non-empty `values`) desyncs every
            # following real player's index by however many empty slots
            # came before them, misattributing/dropping their stats --
            # confirmed against a real match where this produced siege
            # damage stuck at 0 for all 10 players and an identical
            # experience-contribution value duplicated across one whole
            # team. `enumerate` keeps position and "has no value to record
            # here" independent, which any bot/open slot (absent from
            # `tracker_id_to_toon`, see its `.get()` below) still safely
            # falls through on regardless.
            for real_index, values in enumerate(instance["m_values"], start=1):
                if not values:
                    continue
                real_index = slot_aliases.get(real_index, real_index)
                toon_handle = tracker_id_to_toon.get(real_index)
                player = players.get(toon_handle) if toon_handle else None
                if player is not None:
                    # Each player's slot here isn't a single scalar -- it's a
                    # `{m_value, m_time}` time series (confirmed against
                    # heroprotocol's generated struct for
                    # SScoreResultEvent.m_instanceList[].m_values[]), since a
                    # stat like kills/deaths/assists gets a new entry pushed
                    # every time it changes over the course of the match,
                    # seeded with a baseline `m_value: 0` entry at game start.
                    # `values[0]` was reading that baseline instead of the
                    # final tally -- silently correct for a stat that only
                    # ever gets one push (most damage/healing fields, where a
                    # single entry means `[0] == [-1]`), but wrong for
                    # anything updated more than once, which is exactly
                    # kills/deaths/assists on any match with real combat.
                    player["stats"][field] = int(values[-1]["m_value"])


def _read_archive_file(archive: mpyq.MPQArchive, filename: str) -> bytes:
    """Reads a required stream from the replay's MPQ archive.

    `mpyq.MPQArchive.read_file` returns `None` -- rather than raising --
    when `filename` isn't in the archive's hash table, or resolves to a
    zero-length block entry (see its source: a missing hash entry, an
    `archived_size` of 0, and a block entry without `MPQ_FILE_EXISTS` set
    are all `None` returns, no exception). Feeding that straight into
    `heroprotocol`'s decoders blows up several stack frames deep with an
    opaque `TypeError: cannot convert 'NoneType' object to bytes` (see
    `heroprotocol.decoders.BitPackedBuffer.__init__`), which names neither
    the missing stream nor the actual problem. Fail fast here instead, with
    a `ReplayParseError` that says which stream the archive is missing --
    this is a genuinely incomplete/corrupt replay file, not something a
    decoder fix can address.
    """
    contents = archive.read_file(filename)
    if contents is None:
        raise ReplayParseError(f"Replay archive is missing '{filename}' (corrupt or incomplete replay file).")
    return contents


def parse_replay(
    path: Path,
    calibrations: dict[str, dict[str, dict[str, float]]] | None = None,
    expected_toon_handle: str | None = None,
) -> dict[str, Any]:
    """Parses a `.StormReplay` file into a dict matching `replayPayloadSchema`.

    Raises `ReplayParseError` for anything we can't confidently extract
    (incomplete games, unrecognized hero/map codes) -- or its subclass
    `ReplaySkipped` for a replay that parses fine but is intentionally
    excluded (currently: it includes an AI player). `ingestion.ingest_file`
    treats the two differently: the former is a failure worth surfacing in
    the Debug report, the latter isn't.

    `calibrations` is passed straight through to `build_payload` -- see its
    docstring.
    """
    try:
        archive = mpyq.MPQArchive(str(path))

        header_contents = archive.header["user_data_header"]["content"]
        # Header format is stable across protocol versions, so any build's
        # decoder works here; we just need one that's actually importable
        # (see `_protocol_module`), hence the newest known build rather than
        # `heroprotocol.versions.latest()`.
        header = _protocol_module(max(KNOWN_PROTOCOL_BUILDS)).decode_replay_header(header_contents)
        protocol, fallback_build = _resolve_protocol(header)

        details = protocol.decode_replay_details(_read_archive_file(archive, "replay.details"))
        initdata = protocol.decode_replay_initdata(_read_archive_file(archive, "replay.initData"))
        tracker_events = list(
            protocol.decode_replay_tracker_events(_read_archive_file(archive, "replay.tracker.events"))
        )
        attributes_events = protocol.decode_replay_attributes_events(
            _read_archive_file(archive, "replay.attributes.events")
        )
        battletags = _extract_battletags(archive, details["m_playerList"])

        payload = build_payload(
            header=header,
            details=details,
            initdata=initdata,
            tracker_events=tracker_events,
            attributes_events=attributes_events,
            battletags=battletags,
            replay_hash=hash_replay_file(path),
            calibrations_by_map=calibrations,
            expected_toon_handle=expected_toon_handle,
        )
        if fallback_build is not None:
            # Only fallback decodes are checked: with the exact decoder, a payload that trips
            # this is a parser bug the dedicated guards in `build_payload` (and the API's
            # plausibility check) handle, not a wire-format change.
            issues = coherence_issues(payload)
            if issues:
                raise ReplayIncoherentDecodeError(header["m_version"]["m_baseBuild"], fallback_build, issues)
        # Decoder provenance (PARSER_VERSION 1.21): the build of the protocol module that decoded
        # this replay -- its own build with the exact decoder, the older fallback otherwise. Stored
        # on `matches.protocol_build`, so the API can count fallback-decoded matches per build
        # and a MIN_PARSER_VERSION bump can be weighed after a `heroprotocol` upgrade.
        payload["protocolBuild"] = (
            fallback_build if fallback_build is not None else header["m_version"]["m_baseBuild"]
        )
        return payload
    except ReplayParseError:
        raise
    except Exception as err:
        # Covers both malformed/non-replay files (mpyq raising ValueError on
        # a bad MQP header, etc) and unexpected replay structures (KeyError,
        # IndexError...) — either way, one bad file shouldn't crash the daemon.
        raise ReplayParseError(f"Failed to parse replay ({type(err).__name__}: {err})") from err


def build_payload(
    *,
    header: dict,
    details: dict,
    initdata: dict,
    tracker_events: list[dict],
    attributes_events: dict,
    battletags: dict[str, str],
    replay_hash: str,
    calibrations_by_map: dict[str, dict[str, dict[str, float]]] | None = None,
    # The toon handle of the HotS account folder this replay came from (see
    # accounts_discovery.py). When given, the payload carries the matching
    # player's BattleTag as `selfBattletag`, which is how the API
    # auto-links an account to the token's user.
    expected_toon_handle: str | None = None,
) -> dict[str, Any]:
    """Pure transformation from decoded replay structures to the API payload.

    Split out from `parse_replay` so the event-correlation logic (the part
    most likely to need adjusting against real replays) can be unit tested
    with synthetic data, independent of `mpyq`/`heroprotocol` decoding.

    `calibrations_by_map` is the Daemon's cached `GET /spatial/calibrations`
    dictionary (map slug -> per-layer world bounds dict, layer key -> `{minX,
    maxX, minY, maxY}`), refreshed once per run/batch -- see `app.py`'s
    `_sync_spatial_calibrations`. When the replay's map has an
    entry, the returned dict gains a `spatial` block (see `_extract_spatial`).
    When it doesn't, raw positions are instead collected for
    `ingestion.ingest_file` to POST to `/spatial/samples`, surfaced here
    under the internal `_pendingSpatialSample` key rather than changing this
    function's return type to a tuple (see that function's docstring for
    why). Neither key is present at all if the replay has no
    `SUnitPositionsEvent` (older build) -- not an error, just nothing to do.
    """
    player_list = details["m_playerList"]

    # Checked up front, before any per-player work below: cheaper to bail
    # here than to reach hero/battletag resolution for a bot slot and fail
    # there instead (see `_has_computer_player_attribute`'s docstring for
    # why this needs to be a second signal, alongside the tracker-based
    # "Computer" `PlayerInit` check further down).
    if _has_computer_player_attribute(attributes_events):
        raise ReplaySkipped(
            "Replay includes a computer (AI) player; only real-player matches are ingested.",
            reason="ai_player",
        )

    # Resolved up front (not just at payload-assembly time below): hero
    # resolution itself now needs to know whether this is ARAM, where
    # `HeroAttributeId` is confirmed unreliable (see the hero-resolution
    # loop below and `PARSER_VERSION`'s 1.3 changelog entry).
    game_options = initdata.get("m_syncLobbyState", {}).get("m_gameDescription", {}).get("m_gameOptions", {})
    amm_id = game_options.get("m_ammId")
    game_mode = constants.GAME_MODE_BY_AMM_ID.get(amm_id, constants.DEFAULT_GAME_MODE)

    # Also used below for talents/stats (`EndOfGameTalentChoices` /
    # `SScoreResultEvent`) and, as of `PARSER_VERSION` 1.2, for hero
    # resolution itself via `_talent_ids_by_toon`/`_hero_from_unit_spawn_by_toon`
    # -- see those functions and `_hero_from_any_talent`.
    tracker_id_to_toon: dict[int, str] = {}
    for event in tracker_events:
        if event.get("_event") != "NNet.Replay.Tracker.SStatGameEvent":
            continue
        if _s(event["m_eventName"]) != "PlayerInit":
            continue
        if _s(event["m_stringData"][0]["m_value"]) == "Computer":
            raise ReplaySkipped(
                "Replay includes a computer (AI) player; only real-player matches are ingested.",
                reason="ai_player",
            )
        if len(event["m_stringData"]) < 2:
            # An empty ("Open") lobby slot in an under-filled custom/practice
            # lobby fires its own `PlayerInit` tracker event too, but with
            # only a `PlayerType` entry and no `ToonHandle` -- there's no
            # player to correlate this to, so skip it instead of indexing
            # into a `m_stringData` that doesn't have a second entry.
            continue
        tracker_id = event["m_intData"][0]["m_value"]
        toon_handle = _s(event["m_stringData"][1]["m_value"])
        tracker_id_to_toon[tracker_id] = toon_handle

    talent_ids_by_toon = _talent_ids_by_toon(tracker_events, tracker_id_to_toon)
    unit_spawn_hero_by_toon = _hero_from_unit_spawn_by_toon(tracker_events, tracker_id_to_toon)
    scope_by_player_list_index = _attribute_scope_by_player_list_index(attributes_events, len(player_list))
    is_aram = game_mode == "ARAM"

    players: dict[str, dict[str, Any]] = {}
    for index, player in enumerate(player_list, start=1):
        toon_handle = _toon_handle(player["m_toon"])

        # 1) Primary source: the hero-name prefix of any of this player's own
        # talent picks (`EndOfGameTalentChoices`, tracker-events based -- the
        # same mechanism that already resolves talents/stats/win result
        # further below, and unaffected by the bug described next). Trying
        # every tier (not just the first) makes this resilient to a single
        # tier's talent id not matching any known hero prefix.
        hero_name = _hero_from_any_talent(talent_ids_by_toon.get(toon_handle, []))

        # 2) Ground-truth cross-check: the hero unit that actually spawned
        # for this player (`SUnitBornEvent`) -- tried before the unreliable
        # `HeroAttributeId` fallback below. This matters most for ARAM: its
        # shuffle/reroll pick phase can leave `HeroAttributeId` pointing at
        # the player's *first*, discarded random assignment (very commonly
        # "Arthas"), while the spawned unit always reflects the hero they
        # actually loaded into the match with.
        if hero_name is None:
            hero_name = unit_spawn_hero_by_toon.get(toon_handle)

        # 3) Last resort: `replay.attributes.events`' `HeroAttributeId` (the
        # sole source before PARSER_VERSION 1.2) -- except for ARAM, where
        # it's confirmed unreliable (see PARSER_VERSION's 1.2/1.3 changelog
        # entries and `daemon-python/scripts/diagnose_hero_mapping.py`): an
        # ARAM replay that reaches this point with `hero_name` still unset
        # falls straight through to the `ReplayParseError` below instead of
        # silently recording a wrong hero.
        if hero_name is None and not is_aram:
            scope = scope_by_player_list_index.get(index)
            hero_code = _hero_attribute_code(attributes_events, scope) if scope is not None else None
            hero_name = constants.HERO_DISPLAY_NAMES.get(hero_code) if hero_code else None

        if hero_name is None:
            raise ReplayParseError(f"Could not determine hero for player {_s(player['m_name'])!r}.")

        battletag = battletags.get(toon_handle)
        if battletag is None:
            raise ReplayParseError(f"Could not resolve battletag for player {_s(player['m_name'])!r}")

        team = player["m_teamId"]
        if team not in (0, 1):
            raise ReplayParseError(f"Unsupported team id {team!r} (only 2-team matches are ingested).")

        players[toon_handle] = {
            "battletag": battletag,
            "heroId": _slugify(hero_name),
            "team": team,
            "winner": None,
            "stats": {},
            "talents": [],
        }

    map_internal_name: str | None = None
    gates_open_loop = 0

    for event in tracker_events:
        if event.get("_event") != "NNet.Replay.Tracker.SStatGameEvent":
            continue
        event_name = _s(event["m_eventName"])

        if event_name == "GatesOpen":
            gates_open_loop = event["_gameloop"]

        elif event_name == "EndOfGameTalentChoices":
            tracker_id = event["m_intData"][0]["m_value"]
            toon_handle = tracker_id_to_toon.get(tracker_id)
            player = players.get(toon_handle) if toon_handle else None
            if player is None:
                continue

            player["winner"] = _s(event["m_stringData"][1]["m_value"]) == "Win"

            if map_internal_name is None and len(event["m_stringData"]) > 2:
                map_internal_name = _s(event["m_stringData"][2]["m_value"])

            for entry in event["m_stringData"]:
                key = _s(entry["m_key"])
                if not key.startswith("Tier"):
                    continue
                digits = re.sub(r"\D", "", key)
                tier_index = int(digits) - 1 if digits else -1
                if 0 <= tier_index < len(constants.TALENT_TIER_LEVELS):
                    talent_name = _s(entry["m_value"])
                    player["talents"].append(
                        {
                            "tier": constants.TALENT_TIER_LEVELS[tier_index],
                            "talentId": talent_name,
                            "talentName": talent_name,
                        }
                    )

    _apply_score_event(tracker_events, tracker_id_to_toon, players)

    # Computed here (rather than down by the other payload fields below) so
    # `_score_event_looks_corrupt` -- next -- can gate on it.
    duration_seconds = max(0, round((header["m_elapsedGameLoops"] - gates_open_loop) / _GAMELOOPS_PER_SECOND))

    for player in players.values():
        if player["winner"] is None:
            # No `EndOfGameTalentChoices` for this player at all -- the game
            # never reached a real end, which is expected (not a parse bug)
            # for a Sandbox/practice session left running solo/unfinished:
            # those never fire the event for anyone, since there's no actual
            # win/loss condition to reach. Genuinely corrupt replays that
            # *did* conclude still fail below once `winner` resolves but
            # stats don't.
            raise ReplaySkipped(
                f"Match result missing for player {player['battletag']!r} (game may be incomplete).",
                reason="incomplete_game",
            )
        missing = [f for f in constants.REQUIRED_SCORE_FIELDS if f not in player["stats"]]
        if missing:
            raise ReplayParseError(f"Missing stats {missing} for player {player['battletag']!r}.")

    if _score_event_looks_corrupt(players, duration_seconds):
        # Every `REQUIRED_SCORE_FIELDS` entry present but literally 0 for
        # every player on a real, concluded, >3-minute match -- impossible
        # (even a total no-fight game still accrues non-zero
        # `experienceContribution` for everyone from mere presence). Observed
        # NOTE (PARSER_VERSION 1.20): the cause originally blamed below was
        # wrong -- the real one was `_apply_score_event` reading the *first*
        # of several `SScoreResultEvent`s, an early all-zero snapshot. Kept
        # as a guard against any future regression of the same shape.
        # Originally observed in practice on replays whose `m_baseBuild` is newer than
        # `heroprotocol`'s newest known decoder (see `_build_protocol`'s
        # fallback above): `SScoreResultEvent` still decodes *without
        # raising*, but its `m_values` come back as nothing but each field's
        # baseline `m_value: 0` seed, for every player -- silently
        # indistinguishable, downstream of `_apply_score_event`, from every
        # player's stat genuinely landing on 0. Confirmed against real
        # ingested matches (2026-08) whose `gameVersion` build number was
        # ahead of every entry in `_protocol_versions.KNOWN_PROTOCOL_BUILDS`.
        # Raising here (instead of silently ingesting a payload of zeros, as
        # this parser previously did) turns that into a loud, reported parse
        # failure -- consistent with how ARAM hero resolution already treats
        # an unreliable source as a hard failure rather than a wrong-but-
        # silent answer (see PARSER_VERSION's 1.3 changelog entry).
        raise ReplayParseError(
            "SScoreResultEvent decoded to all-zero stats for every player in a "
            f"{duration_seconds}s match -- not a plausible real result; refusing to "
            "ingest corrupted stats."
        )

    if map_internal_name is None:
        raise ReplayParseError("Could not determine the map played.")
    map_display_name = constants.MAP_DISPLAY_NAMES.get(map_internal_name)
    if map_display_name is None:
        map_display_name = _prettify_pascal_case(map_internal_name)
        logger.warning(
            "Unknown map internal name %r; using best-effort display name %r "
            "(add it to constants.MAP_DISPLAY_NAMES for a curated one).",
            map_internal_name,
            map_display_name,
        )

    region = str(player_list[0]["m_toon"]["m_region"])

    map_slug = _slugify(map_display_name)
    calibrations = calibrations_by_map.get(map_slug) if calibrations_by_map else None

    hero_unit_tags = _hero_unit_tags_by_toon(tracker_events, tracker_id_to_toon)
    deaths = _extract_deaths(tracker_events, hero_unit_tags, tracker_id_to_toon, players, gates_open_loop, calibrations)
    level_snapshots = _extract_level_snapshots(tracker_events, tracker_id_to_toon, players, gates_open_loop)
    structure_events = _extract_structure_events(tracker_events, tracker_id_to_toon, players, gates_open_loop)
    objective_events = _extract_objective_events(tracker_events, gates_open_loop)

    timeline: dict[str, Any] = {
        "deaths": deaths,
        "levelSnapshots": level_snapshots,
        "structureEvents": structure_events,
    }
    # Additive and optional: an older daemon omits it, and a match with no
    # objective event omits it too, so the existing timeline contract is
    # unchanged (same rollout as the 1.8/1.11/1.13 blocks).
    if objective_events:
        timeline["objectives"] = objective_events

    spatial = _extract_spatial(tracker_events, tracker_id_to_toon, players, calibrations) if calibrations else None
    trajectories = (
        _extract_trajectories(tracker_events, tracker_id_to_toon, players, calibrations, gates_open_loop)
        if calibrations
        else []
    )
    pending_points = None if calibrations else _collect_calibration_samples(tracker_events, tracker_id_to_toon, players)

    # Which player is "me": the account folder names the toon handle, so this
    # is a lookup, not a guess. Absent when the folder's account did not play
    # in this replay (a replay copied in from elsewhere), in which case the
    # key is omitted entirely -- the API's field is optional, not nullable.
    self_battletag: str | None = None
    if expected_toon_handle:
        owner = players.get(expected_toon_handle)
        if owner is None:
            logger.info(
                "Account folder toon %s is not in this replay's player list; "
                "no selfBattletag will be sent.",
                expected_toon_handle,
            )
        else:
            self_battletag = owner["battletag"]

    payload = {
        # Blizzard's own field name, kept as-is (not camelCased) since
        # that's what `POST /ingest` reads at the payload root to route
        # through the quarantine/adapter system for builds `DefaultAdapter`
        # hasn't been confirmed compatible with yet (see
        # apps/api/src/routes/ingest.ts and adapters/registry.ts). Dropped
        # silently by `replayPayloadSchema` itself (no `.strict()`), so
        # sending it doesn't affect normal ingestion.
        "m_baseBuild": header["m_version"]["m_baseBuild"],
        "replayHash": replay_hash,
        "parserVersion": constants.PARSER_VERSION,
        "gameVersion": _game_version(header),
        "map": map_slug,
        "gameMode": game_mode,
        "region": region,
        "playedAt": _windows_filetime_to_iso8601(details["m_timeUTC"]),
        "durationSeconds": duration_seconds,
        "timeline": timeline,
        "players": [
            {
                "battletag": p["battletag"],
                "heroId": p["heroId"],
                "team": p["team"],
                "winner": p["winner"],
                "talents": p["talents"],
                **p["stats"],
            }
            for p in players.values()
        ],
    }
    # Only set when the folder's account actually played in this replay, so
    # the key is absent (not null) otherwise -- the API's optional() rejects
    # null, and a null here would get the whole replay rejected.
    if self_battletag:
        payload["selfBattletag"] = self_battletag
    if spatial is not None:
        if trajectories:
            spatial["trajectories"] = trajectories
        payload["spatial"] = spatial
    # Internal, non-schema key: popped by `ingestion.ingest_file` and POSTed
    # to `/spatial/samples` rather than sent to `/ingest` -- see this
    # function's own docstring for why it's smuggled through the return dict
    # instead of a tuple return type. `replayPayloadSchema`'s non-strict
    # `z.object()` would silently drop it even if that pop were ever missed.
    if pending_points:
        payload["_pendingSpatialSample"] = {"mapId": map_slug, "points": pending_points}
    return payload
