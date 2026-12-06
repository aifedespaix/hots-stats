/**
 * Writes public/data/talent-changes.json (the public "changements de talents
 * par patch" pages) from public/data/talents/*.json. Run by
 * sync-talent-details.ts after each sync; by hand:
 *   bun run --filter './apps/web' build:talent-changes
 */
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { HEROES, slugify } from "../../../packages/db/src/catalog";
import type { HeroTalentFile, TalentIndex } from "../app/types/talents";
import { buildTalentChanges } from "../app/utils/talentChanges";
import { normalizeHeroKey } from "../app/utils/talentData";

const ROOT = path.join(import.meta.dir, "..");

export async function writeTalentChanges(): Promise<number> {
  const index = JSON.parse(await readFile(path.join(ROOT, "app/data/talent-index.json"), "utf8")) as TalentIndex;
  // talent file name -> the hero's site slug (/meta/heros/:slug).
  const slugByFile = new Map<string, string>();
  for (const hero of HEROES) {
    const file = index.heroes[normalizeHeroKey(hero.name)];
    if (file) slugByFile.set(file, slugify(hero.name));
  }

  const dir = path.join(ROOT, "public/data/talents");
  const names = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  const files: { name: string; file: HeroTalentFile }[] = [];
  for (const name of names) {
    files.push({ name: name.replace(/\.json$/, ""), file: JSON.parse(await readFile(path.join(dir, name), "utf8")) });
  }
  const fileNameOf = new Map(files.map(({ name, file }) => [file, name]));
  const changes = buildTalentChanges(
    files.map(({ file }) => file),
    (file) => slugByFile.get(fileNameOf.get(file) ?? "") ?? null,
  );
  await writeFile(path.join(ROOT, "public/data/talent-changes.json"), `${JSON.stringify(changes)}\n`);
  return changes.patches.length;
}

if (import.meta.main) {
  const count = await writeTalentChanges();
  console.log(`public/data/talent-changes.json: ${count} patches.`);
}
