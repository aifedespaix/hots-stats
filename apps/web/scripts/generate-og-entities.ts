/**
 * Share cards (1200x630 JPEG) for every public hero and map page:
 * public/og/heros/<slug>.jpg and public/og/cartes/<slug>.jpg, used as og:image /
 * twitter:image by /meta/heros/:slug and /meta/cartes/:mapId (useSiteSeo).
 *
 * Static on purpose (no live winrate): generated once per hero/map, committed,
 * so the production server needs neither satori nor resvg. Re-run after a new
 * hero or map ships (packages/db/src/catalog.ts):
 *   bun run --filter './apps/web' generate:og-entities
 */
import { Resvg } from "@resvg/resvg-js";
import fs from "node:fs/promises";
import path from "node:path";
import satori from "satori";
import sharp from "sharp";
import { HEROES, type HeroRole, MAP_NAMES, slugify } from "../../../packages/db/src/catalog";

const ROOT = path.join(import.meta.dir, "..");
const PUBLIC = path.join(ROOT, "public");
const WIDTH = 1200;
const HEIGHT = 630;

const ROLE: Record<HeroRole, { label: string; color: string }> = {
  Tank: { label: "Tank", color: "#38bdf8" },
  Bruiser: { label: "Bagarreur", color: "#fb923c" },
  RangedAssassin: { label: "Assassin à distance", color: "#f87171" },
  MeleeAssassin: { label: "Assassin au corps à corps", color: "#f472b6" },
  Healer: { label: "Soigneur", color: "#4ade80" },
  Support: { label: "Soutien", color: "#a78bfa" },
};

type Node = { type: string; props: Record<string, unknown> };
const el = (type: string, style: Record<string, unknown>, children?: unknown, extra: Record<string, unknown> = {}): Node => ({
  type,
  props: { style: { display: "flex", ...style }, children, ...extra },
});

async function dataUri(file: string, resize?: { width: number; height: number; fit?: "cover" | "contain" }): Promise<string> {
  let image = sharp(file);
  if (resize) image = image.resize({ ...resize, kernel: "lanczos3" });
  const buffer = await image.png().toBuffer();
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

async function render(markup: Node, fonts: Parameters<typeof satori>[1]["fonts"], out: string) {
  const svg = await satori(markup as Parameters<typeof satori>[0], { width: WIDTH, height: HEIGHT, fonts });
  const png = new Resvg(svg, { fitTo: { mode: "width", value: WIDTH } }).render().asPng();
  await fs.mkdir(path.dirname(out), { recursive: true });
  await sharp(png).jpeg({ quality: 82, mozjpeg: true }).toFile(out);
}

function footer(logo: string): Node {
  return el("div", { alignItems: "center", gap: 16 }, [
    { type: "img", props: { src: logo, width: 52, height: 52 } },
    el("div", { fontSize: 30, color: "#e2e8f0", fontWeight: 700 }, "HotS Analytics"),
  ]);
}

async function main() {
  const font = await fs.readFile(path.join(PUBLIC, "fonts/Bw Modelica/otf/BwModelica-Bold.otf"));
  const fonts = [{ name: "Modelica", data: font, weight: 700 as const, style: "normal" as const }];
  const logo = `data:image/svg+xml;base64,${(await fs.readFile(path.join(PUBLIC, "favicon.svg"))).toString("base64")}`;

  for (const hero of HEROES) {
    const slug = slugify(hero.name);
    const portraitFile = path.join(PUBLIC, "images/heroes/square", `${slug}.png`);
    const portrait = await dataUri(portraitFile, { width: 300, height: 300, fit: "cover" }).catch(() => null);
    const role = ROLE[hero.role];
    const markup = el(
      "div",
      {
        width: "100%",
        height: "100%",
        padding: "64px 80px",
        flexDirection: "column",
        justifyContent: "space-between",
        backgroundImage: `linear-gradient(135deg, #0b1020 0%, #151a33 55%, ${role.color}33 100%)`,
        fontFamily: "Modelica",
        color: "white",
      },
      [
        el("div", { alignItems: "center", gap: 56 }, [
          portrait
            ? {
                type: "img",
                props: {
                  src: portrait,
                  width: 300,
                  height: 300,
                  style: { borderRadius: 32, border: `6px solid ${role.color}` },
                },
              }
            : el("div", { width: 300, height: 300 }),
          el("div", { flexDirection: "column", gap: 18, maxWidth: 680 }, [
            el(
              "div",
              {
                alignSelf: "flex-start",
                fontSize: 26,
                color: role.color,
                border: `2px solid ${role.color}`,
                borderRadius: 999,
                padding: "6px 20px",
                textTransform: "uppercase",
                letterSpacing: 2,
              },
              role.label,
            ),
            el("div", { fontSize: hero.name.length > 14 ? 76 : 96, lineHeight: 1.05 }, hero.name),
            el("div", { fontSize: 34, color: "#cbd5e1" }, "Stats, talents et build"),
          ]),
        ]),
        footer(logo),
      ],
    );
    await render(markup, fonts, path.join(PUBLIC, "og/heros", `${slug}.jpg`));
    process.stdout.write(".");
  }

  for (const name of MAP_NAMES) {
    const slug = slugify(name);
    const background = await dataUri(path.join(PUBLIC, "images/maps/original", `${slug}.jpg`), {
      width: WIDTH,
      height: HEIGHT,
      fit: "cover",
    }).catch(() => null);
    const markup = el(
      "div",
      {
        width: "100%",
        height: "100%",
        fontFamily: "Modelica",
        color: "white",
        backgroundColor: "#0b1020",
        position: "relative",
      },
      [
        ...(background
          ? [{ type: "img", props: { src: background, width: WIDTH, height: HEIGHT, style: { position: "absolute", top: 0, left: 0 } } }]
          : []),
        el(
          "div",
          {
            position: "absolute",
            top: 0,
            left: 0,
            width: "100%",
            height: "100%",
            padding: "64px 80px",
            flexDirection: "column",
            justifyContent: "space-between",
            backgroundImage: "linear-gradient(90deg, rgba(8,12,22,0.95) 0%, rgba(8,12,22,0.75) 55%, rgba(8,12,22,0.25) 100%)",
          },
          [
            el("div", { flexDirection: "column", gap: 20, maxWidth: 760, marginTop: 60 }, [
              el("div", { fontSize: 28, color: "#a78bfa", textTransform: "uppercase", letterSpacing: 3 }, "Champ de bataille"),
              el("div", { fontSize: name.length > 18 ? 76 : 92, lineHeight: 1.05 }, name),
              el("div", { fontSize: 34, color: "#cbd5e1" }, "Meilleurs héros en partie classée"),
            ]),
            footer(logo),
          ],
        ),
      ],
    );
    await render(markup, fonts, path.join(PUBLIC, "og/cartes", `${slug}.jpg`));
    process.stdout.write("+");
  }
  // Which slugs have a card: pages fall back to the generic image for the others
  // (a hero auto-created from a replay before the catalog knew it).
  const manifest = { heroes: HEROES.map((h) => slugify(h.name)).sort(), maps: MAP_NAMES.map(slugify).sort() };
  await fs.writeFile(path.join(ROOT, "app/data/og-entities.json"), `${JSON.stringify(manifest)}\n`);
  console.log(`\n${HEROES.length} héros et ${MAP_NAMES.length} cartes générés dans public/og/.`);
}

await main();
