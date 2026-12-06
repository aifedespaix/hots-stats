export type HeroRole = "Tank" | "Bruiser" | "RangedAssassin" | "MeleeAssassin" | "Healer" | "Support";

/**
 * The public "meilleurs héros par rôle" pages (/meta/roles/:slug): French URL
 * slugs (what French players search for), and a short hand-written intro per
 * role so each page has text of its own, not just a filtered table.
 */
export interface PublicRolePage {
  slug: string;
  role: HeroRole;
  /** Plural, lower-case: "les meilleurs {plural}". */
  plural: string;
  intro: string;
}

export const PUBLIC_ROLE_PAGES: PublicRolePage[] = [
  {
    slug: "tank",
    role: "Tank",
    plural: "tanks",
    intro:
      "Le tank ouvre les combats, encaisse les dégâts et protège ses alliés avec ses contrôles de foule. Un bon tank décide quand l'équipe engage -- et quand elle recule.",
  },
  {
    slug: "bagarreur",
    role: "Bruiser",
    plural: "bagarreurs",
    intro:
      "Le bagarreur tient une voie seul, résiste longtemps au contact et menace la ligne arrière. Il assure souvent le soak de la voie solo et la pression sur les structures.",
  },
  {
    slug: "assassin-distance",
    role: "RangedAssassin",
    plural: "assassins à distance",
    intro:
      "L'assassin à distance inflige l'essentiel des dégâts de l'équipe depuis la seconde ligne. Son placement fait la différence : il doit frapper sans se faire attraper.",
  },
  {
    slug: "assassin-melee",
    role: "MeleeAssassin",
    plural: "assassins au corps à corps",
    intro:
      "L'assassin au corps à corps plonge sur les cibles fragiles pour les éliminer rapidement. Il cherche l'ouverture, puis l'élimination décisive du combat.",
  },
  {
    slug: "soigneur",
    role: "Healer",
    plural: "soigneurs",
    intro:
      "Le soigneur maintient son équipe en vie et rend possibles les combats prolongés. Presque toutes les compositions classées en jouent un.",
  },
  {
    slug: "soutien",
    role: "Support",
    plural: "soutiens",
    intro:
      "Le soutien apporte une utilité unique : boucliers, contrôle de vision, vitesse, réinitialisation des combats. Peu nombreux, ces héros changent la façon de jouer d'une équipe.",
  },
];

export function rolePageBySlug(slug: string): PublicRolePage | undefined {
  return PUBLIC_ROLE_PAGES.find((page) => page.slug === slug);
}

export function rolePageByRole(role: string | null | undefined): PublicRolePage | undefined {
  return PUBLIC_ROLE_PAGES.find((page) => page.role === role);
}
