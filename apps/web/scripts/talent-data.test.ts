import { describe, expect, it } from "vitest";
import {
  applyJsonPatch,
  gameTextToHtml,
  gameTextToPlain,
  lastChangedVersion,
  latestLiveVersion,
  talentSignature,
  withLevelScaling,
} from "./talent-data";

describe("applyJsonPatch", () => {
  it("applies add/replace/remove on objects and arrays, with escaped pointer tokens", () => {
    const doc = { items: { "a/b": { list: [1, 2, 3] }, keep: true, drop: 1 } };
    const out = applyJsonPatch(structuredClone(doc), [
      { op: "replace", path: "/items/a~1b/list/0", value: 10 },
      { op: "add", path: "/items/a~1b/list/1", value: 15 },
      { op: "add", path: "/items/a~1b/list/-", value: 99 },
      { op: "remove", path: "/items/a~1b/list/3" },
      { op: "remove", path: "/items/drop" },
      { op: "add", path: "/items/new", value: { x: 1 } },
    ]);
    expect(out).toEqual({ items: { "a/b": { list: [10, 15, 2, 99] }, keep: true, new: { x: 1 } } });
  });
  it("rejects unknown ops and missing paths", () => {
    expect(() => applyJsonPatch({ a: 1 }, [{ op: "move", path: "/a" }])).toThrow();
    expect(() => applyJsonPatch({ a: 1 }, [{ op: "replace", path: "/b/c", value: 1 }])).toThrow();
  });
});

describe("game text", () => {
  const raw =
    'Gain <c val="bfd4fd" hlt-name="#TooltipNumbers">5%</c> Speed.<n/><n/><img path="@UI/StormTalentInTextQuestIcon"/><c val="e4b800">Quest:</c> deal 37~~0.04~~ damage & <b>stuff</b> <script>alert(1)</script>';
  it("produces escaped HTML with only our spans and line breaks", () => {
    const html = gameTextToHtml(raw);
    expect(html).toBe(
      'Gain <span class="tt-num">5%</span> Speed.<br><br><span class="tt-quest">Quest:</span> deal 37 (+4% per level) damage &amp; stuff alert(1)',
    );
    expect(html).not.toMatch(/<(?!\/?span|br)/);
  });
  it("closes unbalanced spans", () => {
    expect(gameTextToHtml('<c val="ff0000">oops')).toBe('<span class="tt-warn">oops</span>');
  });
  it("formats level scaling per language", () => {
    expect(withLevelScaling("37~~0.0475~~", "fr")).toBe("37 (+4,75 % par niveau)");
    expect(withLevelScaling("37~~0.04~~", "en")).toBe("37 (+4% per level)");
  });
  it("plain text drops markup and scaling", () => {
    expect(gameTextToPlain(raw)).toBe("Gain 5% Speed. Quest: deal 37 damage & stuff alert(1)");
  });
});

describe("talentSignature / lastChangedVersion", () => {
  it("ignores markup-only differences", () => {
    const a = talentSignature({ tier: 1, sort: 2, fullText: '<c val="bfd4fd">5%</c> speed', cooldownText: "Cooldown: 10 seconds" });
    const b = talentSignature({ tier: 1, sort: 2, fullText: '<c val="bfd4fd" hlt-name="x">5%</c>  speed', cooldownText: "<s>Cooldown: 10 seconds</s>" });
    expect(a).toBe(b);
    expect(talentSignature({ tier: 1, sort: 3, fullText: "5% speed" })).not.toBe(a);
  });
  it("finds the start of the final unchanged run", () => {
    const h = (sigs: (string | null)[]) => sigs.map((signature, i) => ({ version: `v${i}`, signature }));
    expect(lastChangedVersion(h(["a", "a", "a"]))).toBeNull();
    expect(lastChangedVersion(h(["a", "b", "b"]))).toBe("v1");
    expect(lastChangedVersion(h([null, null, "a"]))).toBe("v2");
    expect(lastChangedVersion(h(["a", "b", "a"]))).toBe("v2");
  });
});

describe("latestLiveVersion", () => {
  it("skips PTR builds", () => {
    expect(latestLiveVersion(["2.57.1.98746", "2.57.1.98785", "2.58.0.99000_ptr"])).toBe("2.57.1.98785");
    expect(latestLiveVersion(["2.58.0.99000_ptr"])).toBeNull();
  });
});
