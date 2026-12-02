import {
  db,
  heroes,
  matchDeaths,
  matchHeroTrajectories,
  matchLevelSnapshots,
  matchPlayers,
  matchSpatialGrids,
  matchStructureEvents,
  matchObjectiveEvents,
  matches,
  talentPicks,
  userAccounts,
} from "@hots-stats/db";
import {
  type Grid,
  type MatchHeroTrajectory,
  type MatchStructureEvent,
  type MatchObjectiveEvent,
  type MatchTimelineDeath,
  type ReplayPayload,
  cellIndexForPosition,
  gridFromWireArrays,
  incrementCell,
} from "@hots-stats/shared-types";
import { eq, inArray, or, sql } from "drizzle-orm";
import { linkedBattletags } from "../lib/account-scope";
import { displayNameFromSlug, ensureMapExists } from "../lib/ensure-map";
import { computeGameFingerprint } from "../lib/game-fingerprint";
import { isVersionGreater } from "../lib/parser-version";
import { toDbLayer } from "../lib/spatial-layer";
import { type SpatialGridContribution, applySpatialRollupDelta } from "./spatial-rollup.service";

export type UpsertSkipReason = "stale_version" | "not_participant";

export type UpsertResult =
  | { upserted: true; matchId: string }
  | { upserted: false; reason: UpsertSkipReason; matchId: string };

/**
 * Who may *overwrite* an already-stored match. Every field of a payload --
 * `parserVersion` included -- is declared by the client, and the game
 * fingerprint (map + roster) is computable by anyone who knows a match's
 * roster, so without this any Personal Access Token could rewrite the stats
 * of every player in any match just by sending `parserVersion: "99.0"`.
 * Restricted to the account that first uploaded the match, or one whose
 * linked BattleTags include a player of that match (i.e. someone whose own
 * game client produced a copy of this replay). Creating a *new* match is
 * not gated here.
 */
export function mayOverwriteMatch(params: {
  uploaderUserId: string;
  originalUploaderUserId: string | null;
  uploaderBattletags: readonly string[];
  rosterBattletags: readonly string[];
}): boolean {
  if (params.originalUploaderUserId === params.uploaderUserId) return true;
  const roster = new Set(params.rosterBattletags);
  return params.uploaderBattletags.some((battletag) => roster.has(battletag));
}

/** Advisory-lock namespaces (first key of `pg_advisory_xact_lock(int4, int4)`). */
const LOCK_NAMESPACE_FINGERPRINT = 41_001;
const LOCK_NAMESPACE_REPLAY_HASH = 41_002;

/**
 * True if a same-or-older-`parserVersion` re-upload should still be let
 * through the stale-version guard in `upsertReplay` below, because it
 * carries spatial data this match doesn't have the equivalent of yet. Two
 * cases, both driven by server-side calibration state rather than parser
 * code (so neither one is expected to bump PARSER_VERSION on its own):
 *  - the match has no spatial rows at all (`existingSpatialCalibratedAt` is
 *    null both for that case and for a match whose spatial rows predate
 *    this column's existence, i.e. every match as of the migration that
 *    added it -- either way treated as "older than anything", refreshed
 *    once the first calibratedAt-aware payload arrives for it).
 *  - the match already has spatial rows, but from a calibration older than
 *    the one this payload was normalized against -- an admin fixed a
 *    mistake in an *already*-calibrated map's bounds, and this re-upload is
 *    a daemon resync specifically re-sent to pick that fix up (see
 *    `ingestion.sync_spatial_calibrations`'s `invalidate_stale_for_maps`).
 * A payload from a daemon older than PARSER_VERSION 1.18 has no
 * `spatial.calibratedAt` at all -- treated as "can't prove this is fresher"
 * (returns false), same as the guard behaved before this field existed.
 */
function needsSpatialRefresh(
  existingSpatialCalibratedAt: Date | null,
  incomingSpatial: ReplayPayload["spatial"],
): boolean {
  if (incomingSpatial == null) return false;
  if (existingSpatialCalibratedAt == null) return true;
  if (!incomingSpatial.calibratedAt) return false;
  return new Date(incomingSpatial.calibratedAt) > existingSpatialCalibratedAt;
}

interface PlayerSpatialContribution {
  battletag: string;
  heroId: string;
  layer: string;
  gridCols: number;
  gridRows: number;
  presenceGrid: Grid;
  killsGrid: Grid;
  deathsGrid: Grid;
}

/**
 * Derives each hero's per-match spatial grids from `payload.spatial`
 * (presence, pre-gridded by the daemon) and `payload.timeline.deaths`
 * (kills/deaths, bucketed here from each death's normalized `x`/`y` --
 * the daemon only pre-grids presence, not individual deaths). `null` when
 * the replay has no `spatial` block at all (map wasn't calibrated at parse
 * time, or an older daemon build).
 */
function buildSpatialContributions(payload: ReplayPayload): PlayerSpatialContribution[] | null {
  if (!payload.spatial) return null;
  const { cols, rows } = payload.spatial.grid;

  const contributions = new Map<string, PlayerSpatialContribution>();
  const key = (battletag: string, layer: string) => `${battletag}::${layer}`;
  for (const entry of payload.spatial.presence) {
    const layer = toDbLayer(entry.layer);
    contributions.set(key(entry.battletag, layer), {
      battletag: entry.battletag,
      heroId: entry.heroId,
      layer,
      gridCols: cols,
      gridRows: rows,
      presenceGrid: gridFromWireArrays(entry.cellIndex, entry.secondsInCell),
      killsGrid: {},
      deathsGrid: {},
    });
  }

  for (const death of payload.timeline?.deaths ?? []) {
    if (death.x === undefined || death.y === undefined) continue;
    const layer = toDbLayer(death.layer);
    const cellIndex = cellIndexForPosition(death.x, death.y, cols, rows);

    const victim = contributions.get(key(death.battletag, layer));
    if (victim) incrementCell(victim.deathsGrid, cellIndex);

    for (const killerBattletag of death.killers ?? []) {
      const killer = contributions.get(key(killerBattletag, layer));
      if (killer) incrementCell(killer.killsGrid, cellIndex);
    }
  }

  return [...contributions.values()];
}

/**
 * Upserts a replay payload from the daemon.
 *
 * Unknown map/hero slugs are auto-created with a best-effort display name
 * (derived from the slug) rather than rejected, so a new battleground or
 * hero the daemon already knows how to parse doesn't block every replay
 * that features it until someone manually updates the seed list. Heroes
 * created this way get a `null` role (unknown) — see schema/heroes.ts.
 */
export async function upsertReplay(payload: ReplayPayload, uploadedByUserId: string): Promise<UpsertResult> {
  await ensureMapExists(payload.map);

  const heroIds = [...new Set(payload.players.map((p) => p.heroId))];
  const foundHeroes = await db.select({ id: heroes.id }).from(heroes).where(inArray(heroes.id, heroIds));
  const foundHeroIds = new Set(foundHeroes.map((h) => h.id));
  const missingHeroIds = heroIds.filter((id) => !foundHeroIds.has(id));
  if (missingHeroIds.length > 0) {
    await db
      .insert(heroes)
      .values(missingHeroIds.map((id) => ({ id, name: displayNameFromSlug(id), role: null })))
      .onConflictDoNothing();
  }

  const battletags = payload.players.map((p) => p.battletag);
  // match_players.userId is informational after multi-account support (personal
  // stats are scoped by BattleTag set), but it must still be populated or the
  // admin uploads-diagnostics page reads every secondary account as unlinked.
  // A BattleTag can belong to several site accounts, so pick deterministically:
  // whoever holds it as primary, else whoever linked it first.
  const linkedAccounts = await db
    .select({
      id: userAccounts.userId,
      battletag: userAccounts.battletag,
      isPrimary: userAccounts.isPrimary,
      createdAt: userAccounts.createdAt,
    })
    .from(userAccounts)
    .where(inArray(userAccounts.battletag, battletags));
  const userIdByBattletag = new Map<string, string>();
  for (const account of linkedAccounts.sort(
    (a, b) =>
      Number(b.isPrimary) - Number(a.isPrimary) || a.createdAt.getTime() - b.createdAt.getTime(),
  )) {
    if (!userIdByBattletag.has(account.battletag)) {
      userIdByBattletag.set(account.battletag, account.id);
    }
  }

  // Existing-match lookup happens inside the transaction below, under a lock.
  const gameFingerprint = computeGameFingerprint(payload);
  const uploaderBattletags = await linkedBattletags(uploadedByUserId);

  // Grouped by battletag up front so the per-player loop below can look each
  // player's slice up in O(1) instead of re-filtering the whole match's
  // timeline once per player.
  const deathsByBattletag = new Map<string, MatchTimelineDeath[]>();
  for (const death of payload.timeline?.deaths ?? []) {
    const list = deathsByBattletag.get(death.battletag) ?? [];
    list.push(death);
    deathsByBattletag.set(death.battletag, list);
  }
  const levelSnapshotsByBattletag = new Map<string, { atSeconds: number; level: number }[]>();
  for (const snapshot of payload.timeline?.levelSnapshots ?? []) {
    const list = levelSnapshotsByBattletag.get(snapshot.battletag) ?? [];
    list.push({ atSeconds: snapshot.atSeconds, level: snapshot.level });
    levelSnapshotsByBattletag.set(snapshot.battletag, list);
  }

  const spatialContributionsByBattletag = new Map<string, PlayerSpatialContribution[]>();
  for (const c of buildSpatialContributions(payload) ?? []) {
    const list = spatialContributionsByBattletag.get(c.battletag) ?? [];
    list.push(c);
    spatialContributionsByBattletag.set(c.battletag, list);
  }
  const trajectoriesByBattletag = new Map<string, MatchHeroTrajectory[]>();
  for (const t of payload.spatial?.trajectories ?? []) {
    const list = trajectoriesByBattletag.get(t.battletag) ?? [];
    list.push(t);
    trajectoriesByBattletag.set(t.battletag, list);
  }
  const structureEvents: MatchStructureEvent[] = payload.timeline?.structureEvents ?? [];
  // Optional: absent for a daemon older than PARSER_VERSION 1.15 (which
  // doesn't send it yet) and for a match with no objective event.
  const objectiveEvents: MatchObjectiveEvent[] = payload.timeline?.objectives ?? [];

  return db.transaction(async (tx): Promise<UpsertResult> => {
    // Serializes concurrent uploads of the same game -- the common case is a
    // whole premade whose daemons all upload the instant the match ends.
    // Without it, both requests saw "no existing row" and the second INSERT
    // hit the game_fingerprint unique index as a 500. Taken in a fixed order
    // (fingerprint, then file hash) so two transactions can't deadlock; held
    // until commit/rollback.
    await tx.execute(
      sql`select pg_advisory_xact_lock(${LOCK_NAMESPACE_FINGERPRINT}, hashtext(${gameFingerprint}))`,
    );
    await tx.execute(
      sql`select pg_advisory_xact_lock(${LOCK_NAMESPACE_REPLAY_HASH}, hashtext(${payload.replayHash}))`,
    );

    // `replayHash` alone doesn't catch a duplicate: it's a hash of the raw
    // replay file's bytes, and each participant's game client writes its own
    // (non-byte-identical) copy of the same game's replay. `gameFingerprint`
    // is the actual game identity, stable across who uploaded it -- matched
    // in addition to `replayHash` so a resync of the exact same file (whose
    // recomputed fingerprint could in principle drift after a parser fix)
    // still finds its existing row too. See lib/game-fingerprint.ts.
    const [existing] = await tx
      .select({
        id: matches.id,
        parserVersion: matches.parserVersion,
        mapId: matches.mapId,
        spatialCalibratedAt: matches.spatialCalibratedAt,
        uploadedByUserId: matches.uploadedByUserId,
      })
      .from(matches)
      .where(or(eq(matches.replayHash, payload.replayHash), eq(matches.gameFingerprint, gameFingerprint)))
      .limit(1);

    if (existing && !isVersionGreater(payload.parserVersion, existing.parserVersion)) {
      if (!needsSpatialRefresh(existing.spatialCalibratedAt, payload.spatial)) {
        return { upserted: false, reason: "stale_version", matchId: existing.id };
      }
    }

    if (
      existing &&
      !mayOverwriteMatch({
        uploaderUserId: uploadedByUserId,
        originalUploaderUserId: existing.uploadedByUserId,
        uploaderBattletags,
        rosterBattletags: battletags,
      })
    ) {
      return { upserted: false, reason: "not_participant", matchId: existing.id };
    }

    let matchId: string;

    if (existing) {
      matchId = existing.id;

      // Undo this match's *old* contribution to the spatial rollups before
      // its match_players (and, via cascade, match_spatial_grids) are
      // deleted below -- otherwise re-syncing the same match twice would
      // double-count it (see spatial-rollup.service.ts).
      const oldContributions = await tx
        .select({
          battletag: matchPlayers.battletag,
          heroId: matchPlayers.heroId,
          winner: matchPlayers.winner,
          layer: matchSpatialGrids.layer,
          gridCols: matchSpatialGrids.gridCols,
          gridRows: matchSpatialGrids.gridRows,
          presenceGrid: matchSpatialGrids.presenceGrid,
          killsGrid: matchSpatialGrids.killsGrid,
          deathsGrid: matchSpatialGrids.deathsGrid,
        })
        .from(matchPlayers)
        .leftJoin(matchSpatialGrids, eq(matchSpatialGrids.matchPlayerId, matchPlayers.id))
        .where(eq(matchPlayers.matchId, matchId));

      for (const old of oldContributions) {
        if (old.gridCols === null || old.gridRows === null || old.presenceGrid === null || old.layer === null) continue;
        await applySpatialRollupDelta(
          tx,
          {
            mapId: existing.mapId,
            heroId: old.heroId,
            layer: old.layer,
            battletag: old.battletag,
            outcome: old.winner ? "win" : "loss",
            gridCols: old.gridCols,
            gridRows: old.gridRows,
            presenceGrid: old.presenceGrid,
            killsGrid: old.killsGrid ?? {},
            deathsGrid: old.deathsGrid ?? {},
          },
          -1,
        );
      }

      await tx
        .update(matches)
        .set({
          parserVersion: payload.parserVersion,
          gameFingerprint,
          mapId: payload.map,
          gameMode: payload.gameMode,
          region: payload.region,
          gameVersion: payload.gameVersion,
          protocolBuild: payload.protocolBuild ?? null,
          playedAt: new Date(payload.playedAt),
          durationSeconds: payload.durationSeconds,
          spatialCalibratedAt: payload.spatial?.calibratedAt ? new Date(payload.spatial.calibratedAt) : null,
          updatedAt: new Date(),
        })
        .where(eq(matches.id, matchId));
      // Replacing match_players cascades the delete to talent_picks,
      // match_deaths, match_level_snapshots, match_spatial_grids and
      // match_hero_trajectories (all FK'd on matchPlayerId). match_structure_events
      // is FK'd on matchId directly instead (a structure belongs to the match,
      // not to any one player row -- see match-structure-events.ts), so it
      // isn't caught by that cascade and needs its own explicit re-ingest cleanup
      // (same for match_objective_events, also FK'd on matchId -- see
      // match-objective-events.ts).
      await tx.delete(matchPlayers).where(eq(matchPlayers.matchId, matchId));
      await tx.delete(matchStructureEvents).where(eq(matchStructureEvents.matchId, matchId));
      await tx.delete(matchObjectiveEvents).where(eq(matchObjectiveEvents.matchId, matchId));
    } else {
      const [created] = await tx
        .insert(matches)
        .values({
          replayHash: payload.replayHash,
          gameFingerprint,
          parserVersion: payload.parserVersion,
          mapId: payload.map,
          gameMode: payload.gameMode,
          region: payload.region,
          gameVersion: payload.gameVersion,
          protocolBuild: payload.protocolBuild ?? null,
          playedAt: new Date(payload.playedAt),
          durationSeconds: payload.durationSeconds,
          spatialCalibratedAt: payload.spatial?.calibratedAt ? new Date(payload.spatial.calibratedAt) : null,
          uploadedByUserId,
        })
        .returning({ id: matches.id });
      if (!created) {
        throw new Error("Failed to insert match");
      }
      matchId = created.id;
    }

    for (const player of payload.players) {
      const [createdPlayer] = await tx
        .insert(matchPlayers)
        .values({
          matchId,
          userId: userIdByBattletag.get(player.battletag) ?? null,
          battletag: player.battletag,
          heroId: player.heroId,
          team: player.team,
          winner: player.winner,
          kills: player.kills,
          deaths: player.deaths,
          assists: player.assists,
          heroDamage: player.heroDamage,
          siegeDamage: player.siegeDamage,
          healing: player.healing,
          selfHealing: player.selfHealing,
          damageTaken: player.damageTaken,
          experienceContribution: player.experienceContribution,
        })
        .returning({ id: matchPlayers.id });
      if (!createdPlayer) {
        throw new Error("Failed to insert match player");
      }

      if (player.talents.length > 0) {
        await tx.insert(talentPicks).values(
          player.talents.map((talent) => ({
            matchPlayerId: createdPlayer.id,
            tier: talent.tier,
            talentId: talent.talentId,
            talentName: talent.talentName,
          })),
        );
      }

      const deaths = deathsByBattletag.get(player.battletag) ?? [];
      if (deaths.length > 0) {
        await tx.insert(matchDeaths).values(
          deaths.map((death) => ({
            matchPlayerId: createdPlayer.id,
            atSeconds: death.atSeconds,
            x: death.x ?? null,
            y: death.y ?? null,
            layer: death.layer ?? null,
            killers: death.killers ?? null,
            killType: death.killType ?? null,
          })),
        );
      }

      const levelSnapshots = levelSnapshotsByBattletag.get(player.battletag) ?? [];
      if (levelSnapshots.length > 0) {
        await tx.insert(matchLevelSnapshots).values(
          levelSnapshots.map((snapshot) => ({
            matchPlayerId: createdPlayer.id,
            atSeconds: snapshot.atSeconds,
            level: snapshot.level,
          })),
        );
      }

      const spatials = spatialContributionsByBattletag.get(player.battletag) ?? [];
      for (const spatial of spatials) {
        await tx.insert(matchSpatialGrids).values({
          matchPlayerId: createdPlayer.id,
          layer: spatial.layer,
          gridCols: spatial.gridCols,
          gridRows: spatial.gridRows,
          presenceGrid: spatial.presenceGrid,
          killsGrid: spatial.killsGrid,
          deathsGrid: spatial.deathsGrid,
        });

        const contribution: SpatialGridContribution = {
          mapId: payload.map,
          heroId: player.heroId,
          layer: spatial.layer,
          battletag: player.battletag,
          outcome: player.winner ? "win" : "loss",
          gridCols: spatial.gridCols,
          gridRows: spatial.gridRows,
          presenceGrid: spatial.presenceGrid,
          killsGrid: spatial.killsGrid,
          deathsGrid: spatial.deathsGrid,
        };
        await applySpatialRollupDelta(tx, contribution, 1);
      }

      const trajectories = trajectoriesByBattletag.get(player.battletag) ?? [];
      for (const trajectory of trajectories) {
        await tx
          .insert(matchHeroTrajectories)
          .values({
            matchPlayerId: createdPlayer.id,
            layer: toDbLayer(trajectory.layer),
            atSeconds: trajectory.atSeconds,
            x: trajectory.x,
            y: trajectory.y,
          })
          .onConflictDoNothing();
      }
    }

    if (structureEvents.length > 0) {
      await tx.insert(matchStructureEvents).values(
        structureEvents.map((event) => ({
          matchId,
          team: event.team,
          atSeconds: event.atSeconds,
          structureType: event.structureType,
        })),
      );
    }

    if (objectiveEvents.length > 0) {
      await tx.insert(matchObjectiveEvents).values(
        objectiveEvents.map((event) => ({
          matchId,
          team: event.team,
          atSeconds: event.atSeconds,
          kind: event.kind,
          detail: event.detail ?? null,
        })),
      );
    }

    return { upserted: true, matchId } as const;
  });
}
