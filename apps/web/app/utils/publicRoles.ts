export type HeroRole = "Tank" | "Bruiser" | "RangedAssassin" | "MeleeAssassin" | "Healer" | "Support";
export type PublicLocale = "fr" | "en";
type Localized = Record<PublicLocale, string>;

/**
 * The public "best heroes per role" pages (/meta/roles/:slug, /en/meta/roles/:slug):
 * URL slugs in each language (what players search for), and a short
 * hand-written intro per role so each page has text of its own, not just a
 * filtered table. No imports: also used by nuxt.config.ts (route generation).
 */
export interface PublicRolePage {
  role: HeroRole;
  slug: Localized;
  /** Singular label, as in the game ("Bagarreur" / "Bruiser"). */
  label: Localized;
  /** Plural, lower-case: "les meilleurs {plural}" / "best {plural}". */
  plural: Localized;
  intro: Localized;
}

export const PUBLIC_ROLE_PAGES: PublicRolePage[] = [
  {
    role: "Tank",
    slug: { fr: "tank", en: "tank" },
    label: { fr: "Tank", en: "Tank" },
    plural: { fr: "tanks", en: "tanks" },
    intro: {
      fr: "Le tank ouvre les combats, encaisse les dégâts et protège ses alliés avec ses contrôles de foule. Un bon tank décide quand l'équipe engage -- et quand elle recule.",
      en: "The tank starts the fights, soaks the damage and protects allies with crowd control. A good tank decides when the team engages -- and when it backs off.",
    },
  },
  {
    role: "Bruiser",
    slug: { fr: "bagarreur", en: "bruiser" },
    label: { fr: "Bagarreur", en: "Bruiser" },
    plural: { fr: "bagarreurs", en: "bruisers" },
    intro: {
      fr: "Le bagarreur tient une voie seul, résiste longtemps au contact et menace la ligne arrière. Il assure souvent le soak de la voie solo et la pression sur les structures.",
      en: "The bruiser holds a lane alone, survives long in melee range and threatens the backline. It usually handles the solo lane soak and the pressure on structures.",
    },
  },
  {
    role: "RangedAssassin",
    slug: { fr: "assassin-distance", en: "ranged-assassin" },
    label: { fr: "Assassin à distance", en: "Ranged Assassin" },
    plural: { fr: "assassins à distance", en: "ranged assassins" },
    intro: {
      fr: "L'assassin à distance inflige l'essentiel des dégâts de l'équipe depuis la seconde ligne. Son placement fait la différence : il doit frapper sans se faire attraper.",
      en: "The ranged assassin deals most of the team's damage from the second line. Positioning makes the difference: hit hard without getting caught.",
    },
  },
  {
    role: "MeleeAssassin",
    slug: { fr: "assassin-melee", en: "melee-assassin" },
    label: { fr: "Assassin au corps à corps", en: "Melee Assassin" },
    plural: { fr: "assassins au corps à corps", en: "melee assassins" },
    intro: {
      fr: "L'assassin au corps à corps plonge sur les cibles fragiles pour les éliminer rapidement. Il cherche l'ouverture, puis l'élimination décisive du combat.",
      en: "The melee assassin dives onto squishy targets to take them down fast. It waits for the opening, then lands the kill that decides the fight.",
    },
  },
  {
    role: "Healer",
    slug: { fr: "soigneur", en: "healer" },
    label: { fr: "Soigneur", en: "Healer" },
    plural: { fr: "soigneurs", en: "healers" },
    intro: {
      fr: "Le soigneur maintient son équipe en vie et rend possibles les combats prolongés. Presque toutes les compositions classées en jouent un.",
      en: "The healer keeps the team alive and makes long fights winnable. Almost every ranked composition plays one.",
    },
  },
  {
    role: "Support",
    slug: { fr: "soutien", en: "support" },
    label: { fr: "Soutien", en: "Support" },
    plural: { fr: "soutiens", en: "supports" },
    intro: {
      fr: "Le soutien apporte une utilité unique : boucliers, contrôle de vision, vitesse, réinitialisation des combats. Peu nombreux, ces héros changent la façon de jouer d'une équipe.",
      en: "The support brings unique utility: shields, vision control, speed, fight resets. Few in number, these heroes change how a whole team plays.",
    },
  },
];

export function rolePageBySlug(slug: string, locale: PublicLocale = "fr"): PublicRolePage | undefined {
  return PUBLIC_ROLE_PAGES.find((page) => page.slug[locale] === slug);
}

export function rolePageByRole(role: string | null | undefined): PublicRolePage | undefined {
  return PUBLIC_ROLE_PAGES.find((page) => page.role === role);
}
