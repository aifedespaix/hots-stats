import {
  db,
  matchDeaths,
  matchLevelSnapshots,
  matchObjectiveEvents,
  matchPlayers,
  matchStructureEvents,
  matches,
} from "@hots-stats/db";
import type { GameFlowResponse, GameMode } from "@hots-stats/shared-types";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { type Scope, scopeConditions } from "../lib/account-selection";
import { type GameFlowMatch, computeGameFlow } from "../lib/game-flow";
import { type RosterPlayer, resolveSubject } from "../lib/pattern-aggregate";

export interface GameFlowFilters {
  mode?: GameMode[];
  from?: string;
  to?: string;
}

const asTeam = (team: number): 0 | 1 => (team === 1 ? 1 : 0);

/**
 * GET /stats/game-flow: level lead, first objective/fort, game length and
 * death timing vs winning, over the scope's matches (personal only -- every
 * metric is relative to the subject's team). One read per timeline table,
 * all keyed by the subject matches' ids; the maths live in lib/game-flow.ts.
 */
export async function getGameFlow(scope: Scope, filters: GameFlowFilters): Promise<GameFlowResponse> {
  const conditions = scopeConditions([], scope, matchPlayers.battletag);
  if (filters.mode && filters.mode.length > 0) conditions.push(inArray(matches.gameMode, filters.mode));
  if (filters.from) conditions.push(gte(matches.playedAt, new Date(filters.from)));
  if (filters.to) conditions.push(lte(matches.playedAt, new Date(filters.to)));

  const candidates = await db
    .select({
      matchPlayerId: matchPlayers.id,
      matchId: matchPlayers.matchId,
      battletag: matchPlayers.battletag,
      team: matchPlayers.team,
      winner: matchPlayers.winner,
      kills: matchPlayers.kills,
      deaths: matchPlayers.deaths,
      assists: matchPlayers.assists,
      durationSeconds: matches.durationSeconds,
    })
    .from(matchPlayers)
    .innerJoin(matches, eq(matches.id, matchPlayers.matchId))
    .where(conditions.length > 0 ? and(...conditions) : undefined);

  // One subject per match: the scope's first account that played it (same
  // rule as the other progression endpoints).
  const scopedBattletags = scope.mode === "personal" ? scope.battletags : [];
  const byMatch = new Map<string, typeof candidates>();
  for (const row of candidates) {
    const list = byMatch.get(row.matchId) ?? [];
    list.push(row);
    byMatch.set(row.matchId, list);
  }
  const subjects = new Map<string, (typeof candidates)[number]>();
  for (const [matchId, rows] of byMatch) {
    const roster: RosterPlayer[] = rows.map((row) => ({ ...row, team: asTeam(row.team) }));
    const subject = resolveSubject(roster, scopedBattletags);
    const row = subject ? rows.find((r) => r.battletag === subject.battletag) : undefined;
    if (row) subjects.set(matchId, row);
  }

  const matchIds = [...subjects.keys()];
  if (matchIds.length === 0) return computeGameFlow([]);
  const subjectPlayerIds = [...subjects.values()].map((s) => s.matchPlayerId);

  const [levelRows, objectiveRows, structureRows, deathRows] = await Promise.all([
    db
      .select({
        matchId: matchPlayers.matchId,
        team: matchPlayers.team,
        atSeconds: matchLevelSnapshots.atSeconds,
        level: matchLevelSnapshots.level,
      })
      .from(matchLevelSnapshots)
      .innerJoin(matchPlayers, eq(matchPlayers.id, matchLevelSnapshots.matchPlayerId))
      .where(inArray(matchPlayers.matchId, matchIds)),
    db
      .select({
        matchId: matchObjectiveEvents.matchId,
        team: matchObjectiveEvents.team,
        kind: matchObjectiveEvents.kind,
        atSeconds: matchObjectiveEvents.atSeconds,
      })
      .from(matchObjectiveEvents)
      .where(inArray(matchObjectiveEvents.matchId, matchIds)),
    db
      .select({
        matchId: matchStructureEvents.matchId,
        team: matchStructureEvents.team,
        atSeconds: matchStructureEvents.atSeconds,
        structureType: matchStructureEvents.structureType,
      })
      .from(matchStructureEvents)
      .where(inArray(matchStructureEvents.matchId, matchIds)),
    db
      .select({ matchPlayerId: matchDeaths.matchPlayerId, atSeconds: matchDeaths.atSeconds })
      .from(matchDeaths)
      .where(inArray(matchDeaths.matchPlayerId, subjectPlayerIds)),
  ]);

  const flow = new Map<string, GameFlowMatch>();
  const matchIdBySubjectPlayer = new Map<string, string>();
  for (const [matchId, subject] of subjects) {
    matchIdBySubjectPlayer.set(subject.matchPlayerId, matchId);
    flow.set(matchId, {
      team: asTeam(subject.team),
      winner: subject.winner,
      durationSeconds: subject.durationSeconds,
      levels: [],
      objectives: [],
      structures: [],
      subjectDeaths: [],
    });
  }
  for (const row of levelRows) {
    flow.get(row.matchId)?.levels.push({ team: asTeam(row.team), atSeconds: row.atSeconds, level: row.level });
  }
  for (const row of objectiveRows) {
    flow.get(row.matchId)?.objectives.push({
      team: row.team === null ? null : asTeam(row.team),
      kind: row.kind,
      atSeconds: row.atSeconds,
    });
  }
  for (const row of structureRows) {
    flow.get(row.matchId)?.structures.push({
      team: asTeam(row.team),
      atSeconds: row.atSeconds,
      structureType: row.structureType,
    });
  }
  for (const row of deathRows) {
    const matchId = matchIdBySubjectPlayer.get(row.matchPlayerId);
    if (matchId) flow.get(matchId)?.subjectDeaths.push(row.atSeconds);
  }

  return computeGameFlow([...flow.values()]);
}
