/**
 * Pure helpers for scripts/sync-talent-details.ts (kept apart so they can be
 * unit-tested without the network): applying HeroesDataParser's JSON patches,
 * turning the game's tooltip markup into safe HTML, and the per-talent
 * "signature" used to find the build a talent last changed in.
 */

export { buildOfVersion, normalizeHeroKey } from "../app/utils/talentData";

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface JsonPatchOp {
  op: "add" | "remove" | "replace" | string;
  path: string;
  value?: JsonValue;
}

function decodePointerToken(token: string): string {
  return token.replace(/~1/g, "/").replace(/~0/g, "~");
}

/**
 * Applies an RFC 6902 patch in place (only the `add`/`remove`/`replace` ops
 * heroes-data2 emits; anything else throws so a format change is noticed
 * rather than silently producing wrong data).
 */
export function applyJsonPatch(doc: JsonValue, ops: JsonPatchOp[]): JsonValue {
  let root = doc;
  for (const op of ops) {
    if (op.path === "") {
      if (op.op === "add" || op.op === "replace") root = structuredClone(op.value ?? null);
      else throw new Error(`Unsupported root op ${op.op}`);
      continue;
    }
    const tokens = op.path.split("/").slice(1).map(decodePointerToken);
    const last = tokens.pop()!;
    let parent: JsonValue = root;
    for (const token of tokens) {
      if (Array.isArray(parent)) parent = parent[Number(token)] as JsonValue;
      else if (parent && typeof parent === "object") parent = (parent as Record<string, JsonValue>)[token] as JsonValue;
      else throw new Error(`Patch path not found: ${op.path}`);
      if (parent === undefined) throw new Error(`Patch path not found: ${op.path}`);
    }
    const value = op.value === undefined ? null : structuredClone(op.value);
    if (Array.isArray(parent)) {
      const index = last === "-" ? parent.length : Number(last);
      if (op.op === "add") parent.splice(index, 0, value);
      else if (op.op === "replace") parent[index] = value;
      else if (op.op === "remove") parent.splice(index, 1);
      else throw new Error(`Unsupported op ${op.op}`);
    } else if (parent && typeof parent === "object") {
      const obj = parent as Record<string, JsonValue>;
      if (op.op === "add" || op.op === "replace") obj[last] = value;
      else if (op.op === "remove") delete obj[last];
      else throw new Error(`Unsupported op ${op.op}`);
    } else {
      throw new Error(`Patch path not found: ${op.path}`);
    }
  }
  return root;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Game tooltip colors -> our CSS classes (the raw colors are unreadable on a light theme). */
function colorClass(val: string | undefined): string {
  switch ((val ?? "").toLowerCase()) {
    case "bfd4fd":
      return "tt-num";
    case "e4b800":
    case "ffc800":
    case "ffff8a":
      return "tt-quest";
    case "ff6600":
    case "ff0000":
      return "tt-warn";
    default:
      return "tt-hl";
  }
}

/**
 * Game tooltip markup (`<c val="bfd4fd">5%</c>`, `<n/>`, `<img .../>`, ...)
 * -> HTML using only `<span class="tt-...">` and `<br>`: every piece of text is
 * escaped and no attribute from the source survives, so the output is safe to
 * `v-html`. Unknown tags are dropped, their text kept.
 */
export function gameTextToHtml(raw: string | null | undefined, lang: "en" | "fr" = "en"): string {
  if (!raw) return "";
  raw = withLevelScaling(raw, lang);
  let out = "";
  let open = 0;
  const re = /<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g;
  let lastIndex = 0;
  for (let m = re.exec(raw); m; m = re.exec(raw)) {
    out += escapeHtml(raw.slice(lastIndex, m.index));
    lastIndex = re.lastIndex;
    const [, closing, tagName, attrs, selfClosing] = m;
    const tag = tagName!.toLowerCase();
    if (tag === "n") out += "<br>";
    else if (tag === "sp") out += " ";
    else if (tag === "c" || tag === "s") {
      if (closing) {
        if (open > 0) {
          out += "</span>";
          open--;
        }
      } else if (!selfClosing) {
        const val = /val="([^"]*)"/.exec(attrs ?? "")?.[1];
        out += `<span class="${colorClass(val)}">`;
        open++;
      }
    }
    // <img> (quest icon), <d>, <a>, ... dropped.
  }
  out += escapeHtml(raw.slice(lastIndex));
  out += "</span>".repeat(open);
  return out.replace(/ /g, " ").replace(/(<br>\s*){3,}/g, "<br><br>").trim();
}

/**
 * `37~~0.04~~` is the game's "scales by 4% per level" marker (the client
 * shows it as `37 (+4% per level)`).
 */
export function withLevelScaling(raw: string, lang: "en" | "fr" = "en"): string {
  return raw.replace(/~~([0-9.]+)~~/g, (_, ratio: string) => {
    const pct = Math.round(Number(ratio) * 10000) / 100;
    return lang === "fr" ? ` (+${String(pct).replace(".", ",")} % par niveau)` : ` (+${pct}% per level)`;
  });
}

/** Plain text of a game tooltip (tags removed, whitespace normalized). */
export function gameTextToPlain(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/~~[0-9.]+~~/g, "")
    .replace(/<n\/>/g, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/[ \s]+/g, " ")
    .trim();
}

/**
 * What a player would notice changing: the talent's tier and position, and
 * its English description and cooldown/cost (markup-free, so a
 * HeroesDataParser formatting change isn't taken for a balance change).
 */
export function talentSignature(input: {
  tier: number;
  sort: number;
  fullText: string | null | undefined;
  cooldownText?: string | null;
  energyText?: string | null;
}): string {
  return [
    input.tier,
    input.sort,
    gameTextToPlain(input.fullText).toLowerCase(),
    gameTextToPlain(input.cooldownText).replace(/[^0-9.]/g, ""),
    gameTextToPlain(input.energyText).replace(/[^0-9.]/g, ""),
  ].join("|");
}

/**
 * Given a talent's signature at each tracked live version (oldest first,
 * `null` when the talent didn't exist), the first version of the final
 * unchanged run -- i.e. the build it last changed in -- or null when it is
 * identical across the whole tracked history.
 */
export function lastChangedVersion(history: { version: string; signature: string | null }[]): string | null {
  if (history.length === 0) return null;
  const final = history[history.length - 1]!.signature;
  let index = history.length - 1;
  while (index > 0 && history[index - 1]!.signature === final) index--;
  return index === 0 ? null : history[index]!.version;
}

/** Newest live (non-PTR) version of heroes-data2's `.version.json` list, or null. */
export function latestLiveVersion(versions: string[]): string | null {
  const live = versions.filter((v) => !/_ptr$/i.test(v));
  return live.length > 0 ? live[live.length - 1]! : null;
}
