import type { ParsedReplayData } from "../adapters";
import { checkReplayPlausibility } from "../lib/replay-plausibility";
import { linkSelfBattletag } from "./player-accounts.service";
import type { UpsertResult } from "./replay-upsert.service";
import { upsertReplay } from "./replay-upsert.service";

export type ProcessParsedReplayResult =
  | { status: "invalid"; detail: unknown }
  | ({ status: "processed" } & UpsertResult);

/**
 * Everything that happens to a replay once an adapter has turned it into
 * `ParsedReplayData`: plausibility guard, BattleTag auto-linking, upsert.
 *
 * Shared by live ingestion (`ingestReplayPayload`) and quarantine draining
 * (`verifyQuarantinedBuild`) so a replay that waited in quarantine goes
 * through exactly the same checks as one ingested directly -- draining used
 * to call `upsertReplay` straight away, skipping both.
 */
export async function processParsedReplay(
  parsed: ParsedReplayData,
  rawRecord: Record<string, unknown>,
  userId: string,
): Promise<ProcessParsedReplayResult> {
  // Schema-valid but structurally impossible for a real match (see
  // replay-plausibility.ts) -- caught here, before it ever reaches the DB,
  // rather than relying solely on a `parserVersion` bump to notice after
  // the fact.
  const implausibilityReason = checkReplayPlausibility(parsed);
  if (implausibilityReason !== null) {
    return { status: "invalid", detail: implausibilityReason };
  }

  // Account auto-linking: the daemon stamps each payload with the BattleTag of
  // the HotS account folder the replay came from (see accounts_discovery.py).
  // Best-effort -- a linking hiccup must never fail the replay upload, and an
  // ingest from an older daemon simply has no selfBattletag. Only a BattleTag
  // that actually played in this replay is linked: the field is
  // client-declared, so an arbitrary value would let any token attach any
  // player's BattleTag (and with it their personal stats) to its account.
  const selfBattletag = typeof rawRecord.selfBattletag === "string" ? rawRecord.selfBattletag : undefined;
  if (selfBattletag && !parsed.players.some((player) => player.battletag === selfBattletag)) {
    console.warn("Ignoring selfBattletag %s: not a player of this replay", selfBattletag);
  } else if (selfBattletag) {
    try {
      await linkSelfBattletag(userId, selfBattletag, null, "daemon");
    } catch (err) {
      console.warn("Could not auto-link self battletag %s: %s", selfBattletag, err);
    }
  }

  const result = await upsertReplay(parsed, userId);
  return { status: "processed", ...result };
}
