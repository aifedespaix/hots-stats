import { describe, expect, it } from "vitest";
import type { HeroTalentFile, TalentDetail } from "~/types/talents";
import {
  buildOfVersion,
  decodeTalentBuild,
  encodeTalentBuild,
  heroLastTalentChange,
  normalizeHeroKey,
  patchLabel,
  talentDataNotice,
  talentTreeRows,
  talentVersionStatus,
  talentsOfBuild,
} from "./talentData";

function talent(id: string, sort: number, changedIn: string | null = null): TalentDetail {
  return {
    id,
    sort,
    ability: "Q",
    quest: false,
    icon: null,
    name: { en: id, fr: id },
    short: { en: "", fr: "" },
    full: { en: "", fr: "" },
    cooldown: { en: null, fr: null },
    cost: { en: null, fr: null },
    changedIn,
  };
}

const FILE: HeroTalentFile = {
  version: "2.57.1.98785",
  trackedSince: "2.51.0.80333",
  hero: { key: "Butcher", hyperlinkId: "TheButcher", name: { en: "The Butcher", fr: "Le Boucher" } },
  tiers: [
    { tier: 1, talents: [talent("A1", 1), talent("A2", 2), talent("A3", 3, "2.57.0.98285")] },
    { tier: 4, talents: [talent("B1", 1), talent("B2", 2)] },
    { tier: 7, talents: [talent("C1", 1), talent("C2", 2), talent("C3", 3)] },
    { tier: 10, talents: [talent("D1", 1), talent("D2", 2)] },
    { tier: 13, talents: [talent("E1", 1), talent("E2", 2), talent("E3", 3), talent("E4", 4)] },
    { tier: 16, talents: [talent("F1", 1), talent("F2", 2)] },
    { tier: 20, talents: [talent("G1", 1), talent("G2", 2), talent("G3", 3)] },
  ],
};

describe("normalizeHeroKey", () => {
  it("ignores case, accents, punctuation and spaces", () => {
    expect(normalizeHeroKey("Anub’arak")).toBe("anubarak");
    expect(normalizeHeroKey("Lúcio")).toBe("lucio");
    expect(normalizeHeroKey("The Butcher")).toBe("thebutcher");
    expect(normalizeHeroKey("E.T.C.")).toBe("etc");
  });
});

describe("versions", () => {
  it("reads the build of a version string", () => {
    expect(buildOfVersion("2.57.1.98785")).toBe(98785);
    expect(buildOfVersion("2.57.0.98217_ptr")).toBe(98217);
    expect(buildOfVersion(null)).toBeNull();
    expect(buildOfVersion("garbage")).toBeNull();
    expect(patchLabel("2.57.1.98785")).toBe("2.57.1");
  });
});

describe("talentVersionStatus", () => {
  it("is current without a game version or for a game after the last change", () => {
    expect(talentVersionStatus(FILE.tiers[0]!.talents[2]!, null, FILE)).toEqual({ kind: "current" });
    expect(talentVersionStatus(FILE.tiers[0]!.talents[2]!, "2.57.0.98285", FILE)).toEqual({ kind: "current" });
  });
  it("flags a talent changed after the game", () => {
    expect(talentVersionStatus(FILE.tiers[0]!.talents[2]!, "2.55.17.97650", FILE)).toEqual({
      kind: "changed",
      since: "2.57.0.98285",
    });
  });
  it("flags a game older than the tracked history for an unchanged talent", () => {
    expect(talentVersionStatus(FILE.tiers[0]!.talents[0]!, "2.49.0.79000", FILE)).toEqual({
      kind: "old-game",
      trackedSince: "2.51.0.80333",
    });
    expect(talentVersionStatus(FILE.tiers[0]!.talents[0]!, "2.55.17.97650", FILE)).toEqual({ kind: "current" });
  });
  it("tells a retired talent from one newer than the data", () => {
    expect(talentVersionStatus(null, "2.55.17.97650", FILE)).toEqual({ kind: "retired" });
    expect(talentVersionStatus(null, "2.58.0.99000", FILE)).toEqual({ kind: "too-new", dataVersion: "2.57.1.98785" });
  });
});

describe("build codes", () => {
  it("encodes each tier's position, 0 for a missing pick, with the hyperlink id", () => {
    const build = encodeTalentBuild(FILE, [
      { tier: 1, talentId: "A3" },
      { tier: 4, talentId: "B1" },
      { tier: 7, talentId: "C2" },
      { tier: 10, talentId: "D2" },
      { tier: 13, talentId: "E4" },
      { tier: 16, talentId: "F1" },
    ]);
    expect(build).toEqual({ code: "[T3122410,TheButcher]", complete: true });
  });
  it("marks a build with an unknown talent incomplete", () => {
    expect(encodeTalentBuild(FILE, [{ tier: 1, talentId: "Old" }, { tier: 4, talentId: "B2" }])).toEqual({
      code: "[T0200000,TheButcher]",
      complete: false,
    });
  });
  it("decodes codes with or without brackets and surrounding text", () => {
    expect(decodeTalentBuild("[T3122410,TheButcher]")).toEqual({ hero: "TheButcher", positions: [3, 1, 2, 2, 4, 1, null] });
    expect(decodeTalentBuild("mon build: [T1111111,Stitches] gg")?.hero).toBe("Stitches");
    expect(decodeTalentBuild("T2132121,Valla")?.positions).toEqual([2, 1, 3, 2, 1, 2, 1]);
    expect(decodeTalentBuild("hello")).toBeNull();
    expect(decodeTalentBuild("[T12,Valla]")).toBeNull();
  });
  it("round-trips through the hero file", () => {
    const decoded = decodeTalentBuild("[T3122410,TheButcher]")!;
    const resolved = talentsOfBuild(FILE, decoded);
    expect(resolved.map((r) => r?.talent.id ?? null)).toEqual(["A3", "B1", "C2", "D2", "E4", "F1", null]);
    expect(talentsOfBuild(FILE, { hero: "TheButcher", positions: [9, null, null, null, null, null, null] })[0]).toBeNull();
  });
});

describe("talentTreeRows", () => {
  const stats = [
    { tier: 1, talentId: "A2", pickRate: 0.7, winrate: 0.5 },
    { tier: 1, talentId: "Retired", pickRate: 0.1, winrate: 0.4 },
    { tier: 1, talentId: "Retired2", pickRate: 0.2, winrate: 0.4 },
    { tier: 4, talentId: "B1", pickRate: 1, winrate: 0.5 },
  ];
  it("lists every current talent in game order, then retired ones by pick rate", () => {
    const rows = talentTreeRows(FILE, stats, 1);
    expect(rows.map((r) => [r.talentId, r.talent?.sort ?? null, r.stats?.pickRate ?? null])).toEqual([
      ["A1", 1, null],
      ["A2", 2, 0.7],
      ["A3", 3, null],
      ["Retired2", null, 0.2],
      ["Retired", null, 0.1],
    ]);
  });
  it("falls back to stats alone without a file", () => {
    expect(talentTreeRows(null, stats, 1).map((r) => r.talentId)).toEqual(["A2", "Retired2", "Retired"]);
  });
});

describe("talentDataNotice", () => {
  it("flags uploads newer than the talent data only", () => {
    expect(talentDataNotice(null, "2.57.1.98785")).toBeNull();
    expect(talentDataNotice(98785, "2.57.1.98785")).toBeNull();
    expect(talentDataNotice(98000, "2.57.1.98785")).toBeNull();
    expect(talentDataNotice(99100, "2.57.1.98785")?.title).toBe(
      "Talents : données du patch 2.57.1 (build 98785), parties reçues en build 99100",
    );
  });
});

describe("heroLastTalentChange", () => {
  it("returns the newest change, compared by build", () => {
    const file: HeroTalentFile = {
      ...FILE,
      tiers: [
        { tier: 1, talents: [talent("A1", 1, "2.55.15.96370"), talent("A2", 2, "2.55.9.94000")] },
        { tier: 4, talents: [talent("B1", 1, "2.53.1.83632")] },
      ],
    };
    expect(heroLastTalentChange(file)).toBe("2.55.15.96370");
    expect(heroLastTalentChange(FILE)).toBe("2.57.0.98285");
  });

  it("is null when nothing changed or without data", () => {
    expect(heroLastTalentChange({ ...FILE, tiers: [{ tier: 1, talents: [talent("A1", 1)] }] })).toBeNull();
    expect(heroLastTalentChange(null)).toBeNull();
  });
});
