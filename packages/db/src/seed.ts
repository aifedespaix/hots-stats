import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { HEROES, type HeroRole, MAP_NAMES, slugify } from "./catalog";
import { heroes, heroRoleEnum, maps, type NewHero, type NewMap } from "./schema";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL environment variable is required");
}

// Compile-time check that the catalog's role list matches the DB enum.
type DbHeroRole = (typeof heroRoleEnum.enumValues)[number];
const _rolesMatch: [HeroRole, DbHeroRole] extends [DbHeroRole, HeroRole] ? true : never = true;
void _rolesMatch;

async function main() {
  const queryClient = postgres(databaseUrl as string, { max: 1 });
  const db = drizzle(queryClient);

  try {
    const mapRows: NewMap[] = MAP_NAMES.map((name) => ({ id: slugify(name), name }));
    await db.insert(maps).values(mapRows).onConflictDoNothing();

    const heroRows: NewHero[] = HEROES.map(({ name, role }) => ({ id: slugify(name), name, role }));
    await db.insert(heroes).values(heroRows).onConflictDoNothing();

    console.log(`Seeded ${mapRows.length} maps and ${heroRows.length} heroes (existing rows were left untouched).`);
  } finally {
    await queryClient.end();
  }
}

await main();
