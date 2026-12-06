import type { HeroTalentFile, TalentDetail } from "~/types/talents";

/**
 * Pure helpers around the talent details (scripts/sync-talent-details.ts):
 * hero-name normalization, game-version comparisons, "is this talent still
 * the same as in this game?", and the in-game talent build codes.
 *
 * No Nuxt imports: also used by the sync script and unit-tested directly.
 */

export const TALENT_BUILD_TIERS = [1, 4, 7, 10, 13, 16, 20] as const;

/** "Anub'arak" / "Anub’arak" / "Lúcio" / "The Butcher" -> "anubarak" / "lucio" / "thebutcher". */
export function normalizeHeroKey(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

/** "2.57.1.98785" / "2.57.0.98217_ptr" -> 98785 / 98217; null when there is no numeric build. */
export function buildOfVersion(version: string | null | undefined): number | null {
  if (!version) return null;
  const last = version.replace(/_ptr$/i, "").split(".").pop() ?? "";
  const build = Number(last);
  return Number.isFinite(build) && build > 0 ? build : null;
}

/** Newest live build any of the hero's talents changed in ("2.55.15.96370"), null when none changed since the tracked history began. */
export function heroLastTalentChange(file: HeroTalentFile | null | undefined): string | null {
  let latest: { version: string; build: number } | null = null;
  for (const tier of file?.tiers ?? []) {
    for (const talent of tier.talents) {
      const build = buildOfVersion(talent.changedIn);
      if (build !== null && talent.changedIn && (!latest || build > latest.build)) latest = { version: talent.changedIn, build };
    }
  }
  return latest?.version ?? null;
}

/** "2.57.1.98785" -> "2.57.1" (what players call the patch). */
export function patchLabel(version: string): string {
  return version.replace(/_ptr$/i, "").split(".").slice(0, 3).join(".");
}

export type TalentVersionStatus =
  /** Same talent as in the game (or no game version to compare with). */
  | { kind: "current" }
  /** Changed after the game was played: the tooltip describes today's version. */
  | { kind: "changed"; since: string }
  /** Game older than the tracked history and no later change known: may have changed. */
  | { kind: "old-game"; trackedSince: string }
  /** No longer in the game (removed or renamed). */
  | { kind: "retired" }
  /** Game newer than our data: a brand new talent, the data just isn't synced yet. */
  | { kind: "too-new"; dataVersion: string };

export function talentVersionStatus(
  detail: TalentDetail | null,
  gameVersion: string | null | undefined,
  file: Pick<HeroTalentFile, "version" | "trackedSince">,
): TalentVersionStatus {
  const gameBuild = buildOfVersion(gameVersion);
  if (!detail) {
    const dataBuild = buildOfVersion(file.version);
    if (gameBuild !== null && dataBuild !== null && gameBuild > dataBuild) {
      return { kind: "too-new", dataVersion: file.version };
    }
    return { kind: "retired" };
  }
  if (gameBuild === null) return { kind: "current" };
  if (detail.changedIn) {
    const changedBuild = buildOfVersion(detail.changedIn);
    if (changedBuild !== null && gameBuild < changedBuild) return { kind: "changed", since: detail.changedIn };
    return { kind: "current" };
  }
  const trackedBuild = buildOfVersion(file.trackedSince);
  if (trackedBuild !== null && gameBuild < trackedBuild) return { kind: "old-game", trackedSince: file.trackedSince };
  return { kind: "current" };
}

export function findTalent(file: HeroTalentFile | null | undefined, talentId: string): TalentDetail | null {
  if (!file) return null;
  for (const tier of file.tiers) {
    const found = tier.talents.find((t) => t.id === talentId);
    if (found) return found;
  }
  return null;
}

export function tierOfTalent(file: HeroTalentFile | null | undefined, talentId: string): number | null {
  if (!file) return null;
  return file.tiers.find((tier) => tier.talents.some((t) => t.id === talentId))?.tier ?? null;
}

export interface TalentBuildCode {
  /** "[T1321231,Stitches]" */
  code: string;
  /** false when a picked talent couldn't be placed (retired/moved): its digit is 0. */
  complete: boolean;
}

/**
 * In-game talent build code: `[T` + one digit per tier (the talent's 1-based
 * position in that tier, 0 = no pick) + `,` + the hero's hyperlink id + `]`.
 * Pasted in the game's chat, it becomes a link that pre-selects the build.
 * Positions are today's: for an old game whose talents moved, `complete` is
 * false or the code may point to the talent now at that spot.
 */
export function encodeTalentBuild(
  file: HeroTalentFile,
  picks: { tier: number; talentId: string }[],
): TalentBuildCode {
  let complete = true;
  const digits = TALENT_BUILD_TIERS.map((tier) => {
    const pick = picks.find((p) => p.tier === tier);
    if (!pick) return "0";
    const talent = file.tiers.find((t) => t.tier === tier)?.talents.find((t) => t.id === pick.talentId);
    if (!talent) {
      complete = false;
      return "0";
    }
    return String(talent.sort);
  }).join("");
  return { code: `[T${digits},${file.hero.hyperlinkId}]`, complete };
}

export interface DecodedTalentBuild {
  hero: string;
  /** One entry per tier, in order; null where the code has a 0. */
  positions: (number | null)[];
}

/** Parses "[T1321231,Stitches]" (brackets optional, surrounding text ignored). Null when it isn't a build code. */
export function decodeTalentBuild(input: string): DecodedTalentBuild | null {
  const match = /\[T([0-9]{7}),([^\]]+)\]/.exec(input) ?? /^T([0-9]{7}),(\S.*)$/.exec(input.trim());
  if (!match) return null;
  const positions = match[1]!.split("").map((d) => (d === "0" ? null : Number(d)));
  return { hero: match[2]!.trim(), positions };
}

/** Resolves a decoded build's positions to this hero's current talents (null where unknown / no pick). */
export function talentsOfBuild(file: HeroTalentFile, decoded: DecodedTalentBuild): ({ tier: number; talent: TalentDetail } | null)[] {
  return TALENT_BUILD_TIERS.map((tier, index) => {
    const position = decoded.positions[index];
    if (!position) return null;
    const talent = file.tiers.find((t) => t.tier === tier)?.talents.find((t) => t.sort === position);
    return talent ? { tier, talent } : null;
  });
}

export interface TalentTreeRow<S> {
  talentId: string;
  /** Today's talent; null for a talent no longer in the game (stats from older games). */
  talent: TalentDetail | null;
  stats: S | null;
}

/**
 * Full talent tree of a tier: every current talent in its in-game order
 * (with its stats, or none when never picked), then talents that only exist
 * in older games' stats (retired / renamed), most picked first. Without a
 * talent file, falls back to the stats alone.
 */
export function talentTreeRows<S extends { tier: number; talentId: string; pickRate: number }>(
  file: HeroTalentFile | null | undefined,
  stats: S[],
  tier: number,
): TalentTreeRow<S>[] {
  const tierStats = stats.filter((s) => s.tier === tier);
  const current = file?.tiers.find((t) => t.tier === tier)?.talents ?? [];
  const rows: TalentTreeRow<S>[] = current.map((talent) => ({
    talentId: talent.id,
    talent,
    stats: tierStats.find((s) => s.talentId === talent.id) ?? null,
  }));
  const known = new Set(current.map((t) => t.id));
  const extra = tierStats
    .filter((s) => !known.has(s.talentId))
    .sort((a, b) => b.pickRate - a.pickRate)
    .map((s) => ({ talentId: s.talentId, talent: null, stats: s }));
  return [...rows, ...extra];
}

/**
 * /admin notice when players upload games of a build newer than the talent data
 * (`latestSeenBaseBuild` of GET /admin/errors/new-build vs. talent-index.json): the daily
 * talent-data-sync workflow picks the new data up as soon as heroes-data2 publishes it.
 * Null when the data is current (or nothing was uploaded yet).
 */
export function talentDataNotice(
  latestSeenBaseBuild: number | null | undefined,
  dataVersion: string,
): { title: string; description: string } | null {
  const dataBuild = buildOfVersion(dataVersion);
  if (!latestSeenBaseBuild || dataBuild === null || latestSeenBaseBuild <= dataBuild) return null;
  return {
    title: `Talents : données du patch ${patchLabel(dataVersion)} (build ${dataBuild}), parties reçues en build ${latestSeenBaseBuild}`,
    description:
      "La synchro automatique (workflow « Talent data sync », chaque jour) mettra les descriptions à jour dès que " +
      "les données de ce patch seront publiées. En attendant, les nouveaux talents s'affichent sans description.",
  };
}
