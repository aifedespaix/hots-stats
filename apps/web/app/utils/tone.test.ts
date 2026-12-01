import { describe, expect, test } from "vitest";
import { outcomeGlyph, sampledWinrateTone, winrateGlyph } from "./tone";

describe("outcomeGlyph", () => {
  test("points up for a win and down for a loss", () => {
    expect(outcomeGlyph(true)).toBe("▲");
    expect(outcomeGlyph(false)).toBe("▼");
  });
});

describe("winrateGlyph", () => {
  test("points up at or above the threshold", () => {
    expect(winrateGlyph(0.5)).toBe("▲");
    expect(winrateGlyph(0.62)).toBe("▲");
  });

  test("points down below the threshold", () => {
    expect(winrateGlyph(0.49)).toBe("▼");
    expect(winrateGlyph(0)).toBe("▼");
  });

  test("has no glyph without a winrate", () => {
    expect(winrateGlyph(null)).toBeNull();
    expect(winrateGlyph(undefined)).toBeNull();
  });

  test("honours a custom threshold like winrateTone does", () => {
    expect(winrateGlyph(0.2, 0)).toBe("▲");
    expect(winrateGlyph(-0.1, 0)).toBe("▼");
  });
});

describe("sampledWinrateTone", () => {
  test("stays neutral below the minimum sample, whatever the winrate", () => {
    expect(sampledWinrateTone(1, 1)).toBe("default");
    expect(sampledWinrateTone(0, 4)).toBe("default");
    expect(sampledWinrateTone(0.8, undefined)).toBe("default");
  });

  test("stays neutral inside the coin-flip band around 50%", () => {
    expect(sampledWinrateTone(0.5, 40)).toBe("default");
    expect(sampledWinrateTone(0.51, 40)).toBe("default");
    expect(sampledWinrateTone(0.485, 40)).toBe("default");
  });

  test("colours a clear winrate over a real sample", () => {
    expect(sampledWinrateTone(0.6, 5)).toBe("success");
    expect(sampledWinrateTone(0.4, 12)).toBe("danger");
  });

  test("is neutral without a winrate", () => {
    expect(sampledWinrateTone(null, 10)).toBe("default");
  });
});
