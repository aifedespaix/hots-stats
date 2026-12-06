import { describe, expect, test } from "vitest";
import { parseTalentPins, serializeTalentPins, talentAnalyzerRouteQuery } from "./talentAnalyzerQuery";

describe("talent pins in the URL", () => {
  test("round-trips, ordered by tier", () => {
    const pins = { 4: { talentId: "B", talentName: "B" }, 1: { talentId: "A", talentName: "A" } };
    expect(serializeTalentPins(pins)).toBe("1:A,4:B");
    expect(parseTalentPins("1:A,4:B")).toEqual(pins);
  });

  test("drops malformed segments and non-string input", () => {
    expect(parseTalentPins("3:X,4:,abc,20:Z")).toEqual({ 20: { talentId: "Z", talentName: "Z" } });
    expect(parseTalentPins(undefined)).toEqual({});
    expect(parseTalentPins(["1:A"])).toEqual({});
  });
});

describe("talentAnalyzerRouteQuery", () => {
  test("keeps unrelated keys and omits empty values", () => {
    expect(talentAnalyzerRouteQuery({ foo: "1", heroId: "old", pins: "1:A" }, { heroId: "h", mapId: "", pins: {} })).toEqual({
      foo: "1",
      heroId: "h",
    });
  });

  test("writes hero, map and pins", () => {
    expect(
      talentAnalyzerRouteQuery({}, { heroId: "h", mapId: "m", pins: { 7: { talentId: "C", talentName: "C" } } }),
    ).toEqual({ heroId: "h", mapId: "m", pins: "7:C" });
  });
});
