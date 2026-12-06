/**
 * Names of the game's entities (heroes, maps, roles) in both languages, and
 * the two things the site does with them: show them in the visitor's language
 * (`localizeGameNames`, applied once where API data enters the app) and find
 * them whatever language the visitor types (`gameNameMatches`).
 *
 * The API and the database only know English names; French ones come from
 * `app/data/hero-names.json` (generated from the game data by
 * `scripts/build-hero-names.ts`, refreshed with the talent sync) and
 * `MAP_NAMES_FR` below (hand-kept: add the map here when one ships).
 */
import heroNamesJson from "~/data/hero-names.json";
import { PUBLIC_ROLE_PAGES } from "~/utils/publicRoles";

export type AppLocale = "fr" | "en";

export const APP_LOCALES: AppLocale[] = ["fr", "en"];

const HERO_NAMES = heroNamesJson as Record<string, { en: string; fr: string }>;

/** English map name (`MAP_NAMES` in packages/db/src/catalog.ts) -> French name in the game. */
export const MAP_NAMES_FR: Record<string, string> = {
  "Sky Temple": "Temple du Ciel",
  "Towers of Doom": "Tours de la Fatalité",
  "Haunted Mines": "Mines hantées",
  "Battlefield of Eternity": "Champ de bataille de l'Éternité",
  "Blackheart's Bay": "Baie de Cœur-Noir",
  "Cursed Hollow": "Creux maudit",
  "Dragon Shire": "Comté du Dragon",
  "Garden of Terror": "Jardin de la Terreur",
  "Infernal Shrines": "Sanctuaires infernaux",
  "Tomb of the Spider Queen": "Tombe de la Reine araignée",
  "Volskaya Foundry": "Fonderie Volskaya",
  "Warhead Junction": "Carrefour des ogives",
  "Braxis Holdout": "Résistance de Braxis",
  "Hanamura Temple": "Temple d'Hanamura",
  "Alterac Pass": "Passage d'Alterac",
  "Braxis Outpost": "Avant-poste de Braxis",
  "Industrial District": "Quartier industriel",
  "Lost Cavern": "Caverne perdue",
  "Silver City": "Cité d'argent",
};

/** Lowercase, no accents, no punctuation: "Kel'Thuzad" = "kelthuzad", "Luisaile" = "luisaile". */
export function normalizeName(input: string): string {
  return input
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

interface NameEntry {
  en: string;
  fr: string;
}

// normalized name in any language -> the entity's names. Built once.
const HEROES_BY_NAME = new Map<string, NameEntry>();
for (const names of Object.values(HERO_NAMES)) {
  HEROES_BY_NAME.set(normalizeName(names.en), names);
  HEROES_BY_NAME.set(normalizeName(names.fr), names);
}
const MAPS_BY_NAME = new Map<string, NameEntry>();
for (const [en, fr] of Object.entries(MAP_NAMES_FR)) {
  const names = { en, fr };
  MAPS_BY_NAME.set(normalizeName(en), names);
  MAPS_BY_NAME.set(normalizeName(fr), names);
}

/** A hero's name in `locale`, from its name in either language (unchanged when unknown). */
export function heroNameIn(name: string, locale: AppLocale): string {
  return HEROES_BY_NAME.get(normalizeName(name))?.[locale] ?? name;
}

/** A map's name in `locale`, from its name in either language (unchanged when unknown). */
export function mapNameIn(name: string, locale: AppLocale): string {
  return MAPS_BY_NAME.get(normalizeName(name))?.[locale] ?? name;
}

/** A hero's French name from its site slug (a hero not in the catalog yet: null). */
export function heroNameBySlug(slug: string, locale: AppLocale): string | null {
  return HERO_NAMES[slug]?.[locale] ?? null;
}

/** "Bruiser" / "RangedAssassin" in `locale` (the role keys the API sends). */
export function roleNameIn(role: string, locale: AppLocale): string | null {
  return PUBLIC_ROLE_PAGES.find((page) => page.role === role)?.label[locale] ?? null;
}

/**
 * Every name a hero, map or role can be found under: what the visitor typed
 * is matched against all of them, so "Luisaile" and "Brightwing" find the
 * same hero, "Cité d'argent" and "Silver City" the same map.
 */
export function gameNameAliases(name: string | null | undefined): string[] {
  if (!name) return [];
  const names = HEROES_BY_NAME.get(normalizeName(name)) ?? MAPS_BY_NAME.get(normalizeName(name));
  return names ? [names.en, names.fr] : [name];
}

/** The aliases as one string, for a select menu's `filter-fields` (the item's `aliases` field). */
export function gameNameSearchText(name: string | null | undefined): string {
  return gameNameAliases(name).join(" ");
}

/** True when `query` is found in any language's name of the entity displayed as `name`. */
export function gameNameMatches(name: string | null | undefined, query: string): boolean {
  const needle = normalizeName(query);
  if (!needle) return true;
  return gameNameAliases(name).some((alias) => normalizeName(alias).includes(needle));
}

/** Fields of the API's payloads that hold a hero or a map display name. */
const HERO_FIELDS = new Set(["heroName", "friendHeroName", "killerHeroName", "myHeroName"]);
const MAP_FIELDS = new Set(["mapName"]);

/**
 * A copy of an API payload with every hero and map name in `locale`. The API
 * stays English-only (and cacheable); language is a display concern, so it is
 * applied at the single place data enters the app (useApiFetch/usePublicApi)
 * instead of at each of the screens that print a name.
 */
export function localizeGameNames<T>(data: T, locale: AppLocale): T {
  if (Array.isArray(data)) return data.map((item) => localizeGameNames(item, locale)) as T;
  if (data === null || typeof data !== "object") return data;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (typeof value === "string" && HERO_FIELDS.has(key)) out[key] = heroNameIn(value, locale);
    else if (typeof value === "string" && MAP_FIELDS.has(key)) out[key] = mapNameIn(value, locale);
    else out[key] = localizeGameNames(value, locale);
  }
  return out as T;
}
