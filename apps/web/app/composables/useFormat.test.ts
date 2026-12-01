import { describe, expect, test } from "vitest";
import { formatRegion, formatTalentName, talentIconUrl } from "./useFormat";

describe("formatTalentName", () => {
  test("uses the real in-game name from the synced catalog", () => {
    expect(formatTalentName("StitchesPatchworkCreation", "Stitches")).toBe("Patchwork Creation");
  });

  test("falls back to spacing out an unknown key, without the hero prefix", () => {
    expect(formatTalentName("StitchesSomeFutureTalent", "Stitches")).toBe("Some Future Talent");
  });
});

describe("talentIconUrl", () => {
  test("points at the mirrored WebP icon of a known talent", () => {
    expect(talentIconUrl("StitchesPatchworkCreation")).toBe("/images/talents/stitches_patchwork.webp");
  });

  test("is null for an unknown or missing talent", () => {
    expect(talentIconUrl("StitchesSomeFutureTalent")).toBeNull();
    expect(talentIconUrl(undefined)).toBeNull();
  });
});

describe("formatRegion", () => {
  test("names known Battle.net regions and keeps unknown ids readable", () => {
    expect(formatRegion("2")).toBe("Europe");
    expect(formatRegion("42")).toBe("Région 42");
    expect(formatRegion("")).toBe("");
  });
});
