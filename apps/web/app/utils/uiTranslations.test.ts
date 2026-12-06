import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { UI_EN } from "./uiEn";

function vueFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? vueFiles(path) : /\.(vue|ts)$/.test(path) && !path.endsWith(".test.ts") && !path.endsWith("uiEn.ts") ? [path] : [];
  });
}

// Texts that are the same in both languages.
const SAME_IN_BOTH = new Set(["VS", "KDA", "KP%", "Patch", "Game A", "Game B", "Slot A", "Slot B", "vs", "HotS Analytics", "Live Draft"]);

describe("interface translations", () => {
  it("has an English text for every $tr(...) / tr(...) literal", () => {
    const missing: string[] = [];
    for (const file of vueFiles(join(__dirname, ".."))) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/(?:\$tr|\btr)\((?:`((?:[^`\\]|\\.)*)`|"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')\s*[,)]/g)) {
        const text = (match[1] ?? match[2] ?? match[3])!.replace(/\\(.)/g, "$1");
        if (!(text in UI_EN) && !SAME_IN_BOTH.has(text)) missing.push(`${file.split("/app/")[1]}: ${text}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
