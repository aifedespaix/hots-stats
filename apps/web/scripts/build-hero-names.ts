/**
 * Writes app/data/hero-names.json (hero slug -> { en, fr }): the French names
 * the game uses for each hero, read from public/data/talents/*.json (so they
 * are as current as the talent data). Run by sync-talent-details.ts after each
 * sync; by hand: bun run scripts/build-hero-names.ts
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { HEROES, slugify } from "../../../packages/db/src/catalog";
import type { HeroTalentFile, TalentIndex } from "../app/types/talents";
import { normalizeHeroKey } from "../app/utils/talentData";

const ROOT = path.join(import.meta.dir, "..");

export async function writeHeroNames(): Promise<number> {
  const index = JSON.parse(await readFile(path.join(ROOT, "app/data/talent-index.json"), "utf8")) as TalentIndex;
  const names: Record<string, { en: string; fr: string }> = {};
  for (const hero of HEROES) {
    const file = index.heroes[normalizeHeroKey(hero.name)];
    let fr = hero.name;
    if (file) {
      const talents = JSON.parse(
        await readFile(path.join(ROOT, "public/data/talents", `${file}.json`), "utf8"),
      ) as HeroTalentFile;
      fr = talents.hero.name.fr || hero.name;
    }
    names[slugify(hero.name)] = { en: hero.name, fr };
  }
  await writeFile(path.join(ROOT, "app/data/hero-names.json"), `${JSON.stringify(names, null, 1)}\n`);
  return Object.keys(names).length;
}

if (import.meta.main) {
  console.log(`hero-names.json: ${await writeHeroNames()} heroes`);
}
