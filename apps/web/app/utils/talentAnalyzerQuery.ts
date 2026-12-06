import { TALENT_TIERS } from "@hots-stats/shared-types";

/**
 * Pinned talents of the Talent Analyzer, as kept in the page URL
 * (`?pins=1:TalentA,4:TalentB`, same "tier:talentId" format the API takes)
 * so an analysis can be shared, reloaded or navigated back to.
 */
export type TalentPins = Partial<Record<number, { talentId: string; talentName: string }>>;

const isTier = (tier: number) => (TALENT_TIERS as readonly number[]).includes(tier);

export function serializeTalentPins(pins: TalentPins): string {
  return Object.entries(pins)
    .filter(([, pin]) => pin?.talentId)
    .sort(([a], [b]) => Number(a) - Number(b))
    .map(([tier, pin]) => `${tier}:${pin!.talentId}`)
    .join(",");
}

/** Malformed segments (unknown tier, empty id) are dropped, like the API does. */
export function parseTalentPins(raw: unknown): TalentPins {
  if (typeof raw !== "string" || !raw) return {};
  const pins: TalentPins = {};
  for (const part of raw.split(",")) {
    const [tierPart, talentId] = part.split(":");
    const tier = Number(tierPart);
    if (!talentId || !isTier(tier)) continue;
    pins[tier] = { talentId, talentName: talentId };
  }
  return pins;
}

/**
 * The URL query for the analyzer's state: unrelated keys kept, empty values
 * removed (no `?heroId=&mapId=` noise).
 */
export function talentAnalyzerRouteQuery(
  current: Record<string, unknown>,
  state: { heroId: string; mapId: string; pins: TalentPins },
): Record<string, unknown> {
  const next: Record<string, unknown> = { ...current };
  delete next.heroId;
  delete next.mapId;
  delete next.pins;
  const pins = serializeTalentPins(state.pins);
  if (state.heroId) next.heroId = state.heroId;
  if (state.mapId) next.mapId = state.mapId;
  if (pins) next.pins = pins;
  return next;
}
