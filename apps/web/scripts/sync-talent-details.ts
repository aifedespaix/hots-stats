import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { writeHeroNames } from "./build-hero-names";
import { writeTalentChanges } from "./build-talent-changes";
import {
  applyJsonPatch,
  buildOfVersion,
  gameTextToHtml,
  gameTextToPlain,
  lastChangedVersion,
  latestLiveVersion,
  normalizeHeroKey,
  talentSignature,
  type JsonPatchOp,
  type JsonValue,
} from "./talent-data";

/**
 * Builds the talent *details* the web app shows in its tooltips and talent
 * trees: French and English names and descriptions, cooldown/cost, each
 * talent's position in its tier (what the in-game build codes
 * `[T1321231,Stitches]` are made of), and the patch it last changed in.
 *
 * Source: HeroesToolChest's heroes-data (archived, builds <= 2.55.16) and
 * heroes-data2 (newer builds, stored as JSON patches from a "full" root),
 * extracted from the game files by HeroesDataParser.
 *
 * Only the latest live (non-PTR) build is shown. Earlier builds are only read
 * to date each talent's last change, so a match played before it can say
 * "this talent changed since this game".
 *
 * Writes:
 *  - public/data/talents/<hero>.json: one file per hero, loaded on demand.
 *  - app/data/talent-index.json: bundled; hero name -> file, French talent
 *    names, current version and how far back the history goes.
 *  - app/data/talent-catalog.json: adds talents the catalog
 *    (scripts/sync-talents.ts) doesn't know yet, with their icons.
 *
 *   bun run scripts/sync-talent-details.ts            # always regenerate
 *   bun run scripts/sync-talent-details.ts --if-newer # only if heroes-data2 has a newer live build
 *
 * `--if-newer` is what .github/workflows/talent-data-sync.yml runs every day: it
 * exits early (nothing written) unless heroes-data2's newest live build is
 * above `talent-index.json`'s, and reports `updated`/`version` to
 * $GITHUB_OUTPUT when run in Actions.
 *
 * Re-run after each HotS patch (and after scripts/sync-talents.ts if you run
 * it, since that one rewrites the catalog from scratch).
 */

const ROOT = path.resolve(import.meta.dir, "..");
const CACHE_DIR = path.join(ROOT, ".talent-sync-cache/details");
const HERO_FILES_DIR = path.join(ROOT, "public/data/talents");
const INDEX_PATH = path.join(ROOT, "app/data/talent-index.json");
const CATALOG_PATH = path.join(ROOT, "app/data/talent-catalog.json");
const ICON_DIR = path.join(ROOT, "public/images/talents");
const ICON_SIZE = 48;
const CONCURRENCY = 6;

const DATA2_BASE = "https://raw.githubusercontent.com/HeroesToolChest/heroes-data2/main/heroesdata";
const DATA1_BASE = "https://raw.githubusercontent.com/HeroesToolChest/heroes-data/master/heroesdata";
const IMAGES_BASE = "https://raw.githubusercontent.com/HeroesToolChest/heroes-images/master/heroesimages/abilitytalents";

/**
 * Live builds of the archived heroes-data repository, oldest first (it can't
 * be listed without the GitHub API; found by probing the builds of
 * daemon-python/src/_protocol_versions.py). 2.55.16.97039 itself is read from
 * heroes-data2.
 */
const LEGACY_LIVE_VERSIONS = [
  "2.51.0.80333", "2.51.1.80702", "2.51.2.81376", "2.52.0.81700", "2.52.1.82169", "2.52.2.82624",
  "2.53.0.83004", "2.53.0.83077", "2.53.0.83086", "2.53.1.83632", "2.53.1.83716", "2.53.2.84200",
  "2.53.2.84249", "2.54.0.85027", "2.54.2.85311", "2.54.2.85551", "2.54.2.85576", "2.54.3.85894",
  "2.54.4.86223", "2.55.0.86938", "2.55.1.87306", "2.55.2.87774", "2.55.2.87990", "2.55.2.88122",
  "2.55.3.88481", "2.55.3.88936", "2.55.3.89754", "2.55.3.90670", "2.55.3.90966", "2.55.3.91020",
  "2.55.3.91081", "2.55.3.91093", "2.55.4.91368", "2.55.4.91418", "2.55.4.91769", "2.55.5.92264",
  "2.55.6.92665", "2.55.7.93009", "2.55.7.93054", "2.55.7.93151", "2.55.8.93357", "2.55.8.93382",
  "2.55.9.93565", "2.55.9.93613", "2.55.9.93640", "2.55.10.93810", "2.55.11.94189", "2.55.11.94387",
  "2.55.11.94470", "2.55.12.94714", "2.55.12.94786", "2.55.13.95213", "2.55.13.95301", "2.55.14.95774",
  "2.55.14.95817", "2.55.14.95918", "2.55.15.96370", "2.55.15.96443", "2.55.15.96477",
];

const TIERS = [1, 4, 7, 10, 13, 16, 20] as const;

// --- download / cache ------------------------------------------------------

// curl rather than fetch(): Bun's fetch hits ECONNRESET through some outbound
// proxies (same reason as mirror-hero-images.ts).
async function download(url: string, dest: string): Promise<boolean> {
  if (existsSync(dest)) return true;
  await mkdir(path.dirname(dest), { recursive: true });
  // Unique temp name: two versions can share one file (`duplicate` in .hdp.json).
  const part = `${dest}.${process.pid}.${Math.random().toString(36).slice(2)}.part`;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const proc = Bun.spawn(["curl", "-sS", "-f", "-o", part, url], { stderr: "pipe" });
    if ((await proc.exited) === 0) {
      await rename(part, dest);
      return true;
    }
    await Bun.sleep(500 * attempt);
  }
  return false;
}

async function fetchJson<T>(url: string, cacheName: string, { cache = true } = {}): Promise<T | null> {
  const dest = path.join(CACHE_DIR, cacheName);
  if (!cache) await rm(dest, { force: true });
  if (!(await download(url, dest))) return null;
  return JSON.parse(await readFile(dest, "utf8")) as T;
}

async function pool<T>(items: T[], worker: (item: T) => Promise<void>) {
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < items.length) await worker(items[next++]!);
    }),
  );
}

// --- normalized view of one build -----------------------------------------

interface RawTalent {
  id: string;
  hero: string; // HDP hero key ("Stitches", "Butcher", ...)
  tier: number;
  sort: number;
  ability: string;
  quest: boolean;
  icon: string | null;
  text: (field: "name" | "short" | "full" | "cooldown" | "energy") => string | null;
}

/** heroes-data2 (HDP 5): items[hero].talents.Level1[] / gamestrings items.talent.<field>[linkId]. */
function talentsFromData2(herodata: JsonValue, strings: JsonValue): RawTalent[] {
  const heroes = (herodata as { items: Record<string, { talents?: Record<string, Record<string, JsonValue>[]> }> }).items;
  const talentStrings = (strings as { items: { talent: Record<string, Record<string, string>> } }).items.talent;
  const fieldMap = { name: "name", short: "shortText", full: "fullText", cooldown: "cooldownText", energy: "energyText" } as const;
  const out: RawTalent[] = [];
  for (const [hero, data] of Object.entries(heroes)) {
    for (const [level, talents] of Object.entries(data.talents ?? {})) {
      const tier = Number(level.replace(/\D/g, ""));
      for (const t of talents) {
        const linkId = t.linkId as string;
        out.push({
          id: t.talentId as string,
          hero,
          tier,
          sort: Number(t.sort),
          ability: String(t.abilityType ?? ""),
          quest: t.isQuest === true,
          icon: (t.icon as string | undefined) ?? null,
          text: (field) => talentStrings[fieldMap[field]]?.[linkId] ?? null,
        });
      }
    }
  }
  return out;
}

/** heroes-data (HDP 4): hero.talents.level1[] / gamestrings.abiltalent.<field>["nameId|buttonId|type|passive"]. */
function talentsFromData1(herodata: JsonValue, strings: JsonValue): RawTalent[] {
  const heroes = herodata as Record<string, { talents?: Record<string, Record<string, JsonValue>[]> }>;
  const abil = (strings as { gamestrings: { abiltalent: Record<string, Record<string, string>> } }).gamestrings.abiltalent;
  // Index each field by its "nameId|buttonId" prefix.
  const byPrefix: Record<string, Map<string, string>> = {};
  for (const [field, entries] of Object.entries(abil)) {
    const map = new Map<string, string>();
    for (const [key, value] of Object.entries(entries)) {
      const [nameId, buttonId] = key.split("|");
      map.set(`${nameId}|${buttonId}`, value);
    }
    byPrefix[field] = map;
  }
  const out: RawTalent[] = [];
  for (const [hero, data] of Object.entries(heroes)) {
    for (const [level, talents] of Object.entries(data.talents ?? {})) {
      const tier = Number(level.replace(/\D/g, ""));
      for (const t of talents) {
        const prefix = `${t.nameId}|${t.buttonId}`;
        out.push({
          id: t.nameId as string,
          hero,
          tier,
          sort: Number(t.sort),
          ability: String(t.abilityType ?? ""),
          quest: t.isQuest === true,
          icon: (t.icon as string | undefined) ?? null,
          text: (field) => byPrefix[field]?.get(prefix) ?? null,
        });
      }
    }
  }
  return out;
}

function signaturesOf(talents: RawTalent[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const t of talents) {
    map.set(
      t.id,
      talentSignature({
        tier: t.tier,
        sort: t.sort,
        fullText: t.text("full"),
        cooldownText: t.text("cooldown"),
        energyText: t.text("energy"),
      }),
    );
  }
  return map;
}

// --- output ----------------------------------------------------------------

function iconSlug(icon: string): string {
  return icon.replace(/\.png$/i, "").replace(/^storm_ui_icon_/, "").replace(/[^a-z0-9_-]/gi, "_").toLowerCase();
}

function plainOrNull(raw: string | null): string | null {
  const text = gameTextToPlain(raw);
  return text || null;
}

interface Snapshot {
  version: string;
  talentsEn: RawTalent[];
  frById: Map<string, RawTalent>;
  heroes: Record<string, { hyperlinkId: string }>;
  heroNames: { en: Record<string, string>; fr: Record<string, string> };
}

/** Step outputs for GitHub Actions (no-op elsewhere). */
async function writeOutput(values: Record<string, string>) {
  const file = process.env.GITHUB_OUTPUT;
  if (!file) return;
  const lines = Object.entries(values).map(([k, v]) => `${k}=${v}\n`).join("");
  await appendFile(file, lines);
}

async function main() {
  await mkdir(CACHE_DIR, { recursive: true });
  await mkdir(HERO_FILES_DIR, { recursive: true });

  const versionMeta = await fetchJson<{ versions: string[] }>(`${DATA2_BASE}/.version.json`, "v2/version.json", { cache: false });
  if (!versionMeta) throw new Error("Cannot download heroes-data2's .version.json");
  if (process.argv.includes("--if-newer")) {
    const current = (JSON.parse(await readFile(INDEX_PATH, "utf8")) as { version: string }).version;
    const available = latestLiveVersion(versionMeta.versions);
    const currentBuild = buildOfVersion(current) ?? 0;
    const availableBuild = buildOfVersion(available) ?? 0;
    if (availableBuild <= currentBuild) {
      console.log(`Talent data up to date (${current}; newest live source build: ${available ?? "none"}).`);
      await writeOutput({ updated: "false", version: current });
      return;
    }
    console.log(`Newer live build ${available} (current ${current}): syncing.`);
  }

  // 1. Legacy (archived repo) live builds: only English signatures are needed.
  const history: { version: string; signatures: Map<string, string> }[] = [];
  const legacyFiles = new Map<string, { data: string; strings: string } | null>();
  await pool(LEGACY_LIVE_VERSIONS, async (version) => {
    const meta = await fetchJson<{ extracted?: boolean; duplicate?: Record<string, string> }>(
      `${DATA1_BASE}/${version}/.hdp.json`,
      `v1/${version}/hdp.json`,
    );
    if (!meta || meta.extracted === false) {
      legacyFiles.set(version, null);
      return;
    }
    const dataVersion = meta.duplicate?.data ?? version;
    const stringsVersion = meta.duplicate?.gamestrings ?? meta.duplicate?.gamestring ?? version;
    const data = `v1/${dataVersion}/herodata.json`;
    const strings = `v1/${stringsVersion}/enus.json`;
    const okData = await download(
      `${DATA1_BASE}/${dataVersion}/data/herodata_${buildOfVersion(dataVersion)}_localized.json`,
      path.join(CACHE_DIR, data),
    );
    const okStrings = await download(
      `${DATA1_BASE}/${stringsVersion}/gamestrings/gamestrings_${buildOfVersion(stringsVersion)}_enus.json`,
      path.join(CACHE_DIR, strings),
    );
    legacyFiles.set(version, okData && okStrings ? { data, strings } : null);
  });
  for (const version of LEGACY_LIVE_VERSIONS) {
    const files = legacyFiles.get(version);
    if (!files) {
      console.log(`skip ${version} (not extracted / not downloadable)`);
      continue;
    }
    const herodata = JSON.parse(await readFile(path.join(CACHE_DIR, files.data), "utf8")) as JsonValue;
    const strings = JSON.parse(await readFile(path.join(CACHE_DIR, files.strings), "utf8")) as JsonValue;
    history.push({ version, signatures: signaturesOf(talentsFromData1(herodata, strings)) });
  }

  // 2. heroes-data2: replay full + patches, in order.
  let herodata: JsonValue = null;
  let enus: JsonValue = null;
  let frfr: JsonValue = null;
  let latest: Snapshot | null = null;

  for (const version of versionMeta.versions) {
    const meta = await fetchJson<{
      json?: "full" | "patch";
      extracted?: boolean;
      files?: { "[data]": { herodata: string }; "[gamestrings]": Record<string, string> };
    }>(`${DATA2_BASE}/${version}/.hdp.json`, `v2/${version}/hdp.json`);
    if (!meta || meta.extracted === false || !meta.files) continue;
    const files = {
      herodata: `${DATA2_BASE}/${version}/data/${meta.files["[data]"].herodata}`,
      enus: `${DATA2_BASE}/${version}/gamestrings/${meta.files["[gamestrings]"].enus}`,
      frfr: `${DATA2_BASE}/${version}/gamestrings/${meta.files["[gamestrings]"].frfr}`,
    };
    const [h, e, f] = await Promise.all([
      fetchJson<JsonValue>(files.herodata, `v2/${version}/herodata.json`),
      fetchJson<JsonValue>(files.enus, `v2/${version}/enus.json`),
      fetchJson<JsonValue>(files.frfr, `v2/${version}/frfr.json`),
    ]);
    if (h === null || e === null || f === null) throw new Error(`Cannot download ${version}`);
    if (meta.json === "full") {
      herodata = h;
      enus = e;
      frfr = f;
    } else {
      if (herodata === null) continue; // a patch before any full root: nothing to apply it to
      herodata = applyJsonPatch(herodata, h as unknown as JsonPatchOp[]);
      enus = applyJsonPatch(enus, e as unknown as JsonPatchOp[]);
      frfr = applyJsonPatch(frfr, f as unknown as JsonPatchOp[]);
    }
    if (/_ptr$/i.test(version)) continue;

    const talentsEn = talentsFromData2(herodata, enus);
    const talentsFr = talentsFromData2(herodata, frfr);
    history.push({ version, signatures: signaturesOf(talentsEn) });
    const heroItems = (herodata as { items: Record<string, { hyperlinkId: string }> }).items;
    const heroStrings = (lang: JsonValue) =>
      (lang as { items: { hero: { name: Record<string, string> } } }).items.hero.name;
    latest = {
      version,
      talentsEn,
      frById: new Map(talentsFr.map((t) => [t.id, t])),
      heroes: Object.fromEntries(Object.entries(heroItems).map(([k, v]) => [k, { hyperlinkId: v.hyperlinkId }])),
      heroNames: { en: { ...heroStrings(enus) }, fr: { ...heroStrings(frfr) } },
    };
  }
  if (!latest) throw new Error("No live version found in heroes-data2");

  // 3. Per-talent last change.
  const changedIn = new Map<string, string | null>();
  for (const t of latest.talentsEn) {
    changedIn.set(
      t.id,
      lastChangedVersion(history.map((h) => ({ version: h.version, signature: h.signatures.get(t.id) ?? null }))),
    );
  }

  // 4. Write one file per hero + the bundled index.
  const catalog = JSON.parse(await readFile(CATALOG_PATH, "utf8")) as Record<string, [string, string | null]>;
  const iconsToFetch = new Map<string, string>();
  const index = {
    version: latest.version,
    trackedSince: history[0]!.version,
    heroes: {} as Record<string, string>,
    hyperlinkIds: {} as Record<string, string>,
    fr: {} as Record<string, string>,
  };
  const byHero = new Map<string, RawTalent[]>();
  for (const t of latest.talentsEn) byHero.set(t.hero, [...(byHero.get(t.hero) ?? []), t]);

  // Remove stale files (a renamed hero).
  await rm(HERO_FILES_DIR, { recursive: true, force: true });
  await mkdir(HERO_FILES_DIR, { recursive: true });

  for (const [hero, talents] of [...byHero.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const hyperlinkId = latest.heroes[hero]?.hyperlinkId ?? hero;
    const file = hyperlinkId.toLowerCase();
    const nameEn = latest.heroNames.en[hero] ?? hero;
    const nameFr = latest.heroNames.fr[hero] ?? nameEn;
    for (const key of [hero, hyperlinkId, nameEn, nameFr]) {
      const normalized = normalizeHeroKey(key);
      if (normalized && !index.heroes[normalized]) index.heroes[normalized] = file;
    }
    index.hyperlinkIds[file] = hyperlinkId;

    const tiers = TIERS.map((tier) => ({
      tier,
      talents: talents
        .filter((t) => t.tier === tier)
        .sort((a, b) => a.sort - b.sort)
        .map((t) => {
          const fr = latest!.frById.get(t.id);
          const slug = t.icon ? iconSlug(t.icon) : null;
          if (t.icon && slug) iconsToFetch.set(slug, t.icon);
          const nameEnTalent = gameTextToPlain(t.text("name")) || t.id;
          const nameFrTalent = gameTextToPlain(fr?.text("name") ?? null) || nameEnTalent;
          index.fr[t.id] = nameFrTalent;
          if (!catalog[t.id]) catalog[t.id] = [nameEnTalent, slug];
          return {
            id: t.id,
            sort: t.sort,
            ability: t.ability,
            quest: t.quest,
            icon: slug,
            name: { en: nameEnTalent, fr: nameFrTalent },
            short: { en: gameTextToHtml(t.text("short")), fr: gameTextToHtml(fr?.text("short") ?? null, "fr") },
            full: { en: gameTextToHtml(t.text("full")), fr: gameTextToHtml(fr?.text("full") ?? null, "fr") },
            cooldown: { en: plainOrNull(t.text("cooldown")), fr: plainOrNull(fr?.text("cooldown") ?? null) },
            cost: { en: plainOrNull(t.text("energy")), fr: plainOrNull(fr?.text("energy") ?? null) },
            changedIn: changedIn.get(t.id) ?? null,
          };
        }),
    }));
    const out = {
      version: latest.version,
      trackedSince: index.trackedSince,
      hero: { key: hero, hyperlinkId, name: { en: nameEn, fr: nameFr } },
      tiers,
    };
    await writeFile(path.join(HERO_FILES_DIR, `${file}.json`), `${JSON.stringify(out)}\n`);
  }

  // 5. Icons the catalog doesn't have yet.
  const missingIcons: string[] = [];
  await pool([...iconsToFetch.entries()], async ([slug, file]) => {
    const out = path.join(ICON_DIR, `${slug}.webp`);
    if (existsSync(out)) return;
    const raw = path.join(CACHE_DIR, "icons", file);
    if (!(await download(`${IMAGES_BASE}/${file}`, raw))) {
      missingIcons.push(slug);
      return;
    }
    await sharp(raw).resize(ICON_SIZE, ICON_SIZE).webp({ quality: 82 }).toFile(out);
  });
  for (const entry of Object.values(catalog)) {
    if (entry[1] && missingIcons.includes(entry[1]) && !existsSync(path.join(ICON_DIR, `${entry[1]}.webp`))) entry[1] = null;
  }

  const sortKeys = <T>(obj: Record<string, T>) =>
    Object.fromEntries(Object.entries(obj).sort(([a], [b]) => a.localeCompare(b)));
  index.heroes = sortKeys(index.heroes);
  index.hyperlinkIds = sortKeys(index.hyperlinkIds);
  index.fr = sortKeys(index.fr);
  await writeFile(INDEX_PATH, `${JSON.stringify(index)}\n`);
  await writeFile(CATALOG_PATH, `${JSON.stringify(sortKeys(catalog))}\n`);

  const patchCount = await writeTalentChanges();
  console.log(`public/data/talent-changes.json: ${patchCount} patches.`);
  console.log(`app/data/hero-names.json: ${await writeHeroNames()} heroes.`);

  const changed = [...changedIn.values()].filter(Boolean).length;
  await writeOutput({ updated: "true", version: latest.version });
  console.log(`Version ${latest.version}, history since ${index.trackedSince} (${history.length} live builds).`);
  console.log(`${latest.talentsEn.length} talents in ${byHero.size} heroes, ${changed} changed within the tracked history.`);
  if (missingIcons.length) console.log(`Missing icons: ${missingIcons.join(", ")}`);
  console.log(`Downloads cached in ${path.relative(ROOT, CACHE_DIR)}/ (safe to delete).`);
}

await main();
