import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";

/**
 * Builds the talent catalog the web app uses to show real talent names and
 * icons instead of the replay's internal talent key ("StitchesHungryforMore"
 * -> "Hungry for More" + its in-game icon).
 *
 * The daemon stores each pick's `talentTreeId` (see daemon-python/src/parser.py,
 * `talentId`/`talentName` are both that key). heroespatchnotes/heroes-talents
 * (MIT) publishes, per hero, every talent's `talentTreeId`, display name and
 * icon file. This one-off script (like mirror-hero-images.ts) downloads it
 * once and writes:
 *  - app/data/talent-catalog.json: `{ [talentTreeId]: [name, iconSlug | null] }`
 *    -- small enough to bundle (no descriptions).
 *  - public/images/talents/<iconSlug>.webp: each icon, 48px WebP.
 * so the app never hotlinks a third-party host at runtime. Re-run when a
 * patch adds talents; unknown keys keep falling back to the spaced-out key.
 * This rewrites the catalog from scratch: run scripts/sync-talent-details.ts
 * after it (`bun run sync:talents` runs both), which adds French names,
 * descriptions and the talents heroes-talents doesn't know yet.
 *
 *   bun run scripts/sync-talents.ts
 */

// Same list as mirror-hero-images.ts (packages/db/src/seed.ts's HEROES).
const HERO_NAMES = [
  "Abathur", "Alarak", "Alexstrasza", "Ana", "Anduin", "Anub'arak", "Artanis", "Arthas", "Auriel", "Azmodan",
  "Blaze", "Brightwing", "Cassia", "Chen", "Cho", "Chromie", "Deathwing", "Deckard", "Dehaka", "Diablo",
  "D.Va", "E.T.C.", "Falstad", "Fenix", "Gall", "Garrosh", "Gazlowe", "Genji", "Greymane", "Gul'dan",
  "Hanzo", "Hogger", "Illidan", "Imperius", "Jaina", "Johanna", "Junkrat", "Kael'thas", "Kel'Thuzad", "Kerrigan",
  "Kharazim", "Leoric", "Li Li", "Li-Ming", "Lt. Morales", "Lucio", "Lunara", "Maiev", "Malfurion", "Mal'Ganis",
  "Malthael", "Medivh", "Mei", "Mephisto", "Muradin", "Murky", "Nazeebo", "Nova", "Orphea", "Probius",
  "Qhira", "Ragnaros", "Raynor", "Rehgar", "Rexxar", "Samuro", "Sgt. Hammer", "Sonya", "Stitches", "Stukov",
  "Sylvanas", "Tassadar", "The Butcher", "The Lost Vikings", "Thrall", "Tracer", "Tychus", "Tyrael", "Tyrande", "Uther",
  "Valeera", "Valla", "Varian", "Xalatath", "Xul", "Whitemane", "Yrel", "Zagara", "Zarya", "Zeratul", "Zul'jin",
];

// heroes-talents file names: lowercase, punctuation stripped -- except these.
const SOURCE_FILE_OVERRIDES: Record<string, string> = {
  Cho: "chogall",
  "The Lost Vikings": "lostvikings",
};

const SOURCE_BASE = "https://raw.githubusercontent.com/heroespatchnotes/heroes-talents/master";
const ROOT = path.resolve(import.meta.dir, "..");
const CATALOG_PATH = path.join(ROOT, "app/data/talent-catalog.json");
const ICON_DIR = path.join(ROOT, "public/images/talents");
const TMP_DIR = path.join(ROOT, ".talent-sync-cache");
const ICON_SIZE = 48;
const CONCURRENCY = 6;

interface SourceTalent {
  talentTreeId: string;
  name: string;
  icon: string;
}

// curl rather than fetch(): Bun's fetch hits ECONNRESET through some outbound
// proxies (same reason as mirror-hero-images.ts).
async function download(url: string, dest: string): Promise<boolean> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const proc = Bun.spawn(["curl", "-sS", "-f", "-o", dest, url], { stderr: "pipe" });
    if ((await proc.exited) === 0) return true;
    await Bun.sleep(500 * attempt);
  }
  return false;
}

function sourceFile(hero: string): string {
  return SOURCE_FILE_OVERRIDES[hero] ?? hero.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** "storm_ui_icon_stitches_patchwork.png" -> "stitches_patchwork" (public file name, without extension). */
function iconSlug(icon: string): string {
  return icon.replace(/\.png$/i, "").replace(/^storm_ui_icon_/, "").replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
}

async function pool<T>(items: T[], worker: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < items.length) await worker(items[next++]!);
    }),
  );
}

async function main() {
  await mkdir(TMP_DIR, { recursive: true });
  await mkdir(ICON_DIR, { recursive: true });
  await mkdir(path.dirname(CATALOG_PATH), { recursive: true });

  const catalog: Record<string, [string, string | null]> = {};
  const icons = new Map<string, string>(); // slug -> source file name
  const missingHeroes: string[] = [];

  await pool(HERO_NAMES, async (hero) => {
    const dest = path.join(TMP_DIR, `${sourceFile(hero)}.json`);
    if (!existsSync(dest) && !(await download(`${SOURCE_BASE}/hero/${sourceFile(hero)}.json`, dest))) {
      missingHeroes.push(hero);
      return;
    }
    const data = JSON.parse(await readFile(dest, "utf8")) as { talents: Record<string, SourceTalent[]> };
    for (const talents of Object.values(data.talents)) {
      for (const talent of talents) {
        const slug = talent.icon ? iconSlug(talent.icon) : null;
        if (slug) icons.set(slug, talent.icon);
        catalog[talent.talentTreeId] = [talent.name, slug];
      }
    }
  });

  const missingIcons: string[] = [];
  await pool([...icons.entries()], async ([slug, file]) => {
    const out = path.join(ICON_DIR, `${slug}.webp`);
    if (existsSync(out)) return;
    const raw = path.join(TMP_DIR, file);
    if (!existsSync(raw) && !(await download(`${SOURCE_BASE}/images/talents/${file}`, raw))) {
      missingIcons.push(slug);
      return;
    }
    await sharp(raw).resize(ICON_SIZE, ICON_SIZE).webp({ quality: 82 }).toFile(out);
  });
  // An icon that failed to download must not be referenced.
  for (const entry of Object.values(catalog)) {
    if (entry[1] && missingIcons.includes(entry[1])) entry[1] = null;
  }

  const sorted = Object.fromEntries(Object.entries(catalog).sort(([a], [b]) => a.localeCompare(b)));
  await writeFile(CATALOG_PATH, `${JSON.stringify(sorted)}\n`);

  console.log(`${Object.keys(sorted).length} talents, ${icons.size - missingIcons.length} icons.`);
  if (missingHeroes.length) console.log(`No source data for: ${missingHeroes.join(", ")}`);
  if (missingIcons.length) console.log(`Missing icons: ${missingIcons.length}`);
  console.log(`Downloads cached in ${path.relative(ROOT, TMP_DIR)}/ (safe to delete).`);
}

await main();
