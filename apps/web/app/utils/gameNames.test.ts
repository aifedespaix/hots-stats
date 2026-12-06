import { describe, expect, it } from "vitest";
import { MAP_NAMES } from "../../../../packages/db/src/catalog";
import {
  MAP_NAMES_FR,
  gameNameAliases,
  gameNameMatches,
  heroNameIn,
  localizeGameNames,
  mapNameIn,
  roleNameIn,
} from "./gameNames";

describe("gameNames", () => {
  it("names a hero in either language, from either language", () => {
    expect(heroNameIn("Brightwing", "fr")).toBe("Luisaile");
    expect(heroNameIn("Luisaile", "en")).toBe("Brightwing");
    expect(heroNameIn("Kel'Thuzad", "fr")).toMatch(/^Kel.Thuzad$/);
    expect(heroNameIn("Unknown Hero", "fr")).toBe("Unknown Hero");
  });

  it("names a map in either language", () => {
    expect(mapNameIn("Sky Temple", "fr")).toBe("Temple du Ciel");
    expect(mapNameIn("Temple du Ciel", "en")).toBe("Sky Temple");
  });

  it("knows a French name for every map of the catalog", () => {
    expect(MAP_NAMES.filter((name) => !MAP_NAMES_FR[name])).toEqual([]);
  });

  it("finds a hero or a map whatever language is typed", () => {
    expect(gameNameMatches("Brightwing", "luisaile")).toBe(true);
    expect(gameNameMatches("Luisaile", "BRIGHT")).toBe(true);
    expect(gameNameMatches("Brightwing", "illidan")).toBe(false);
    expect(gameNameMatches("Silver City", "cite d'arg")).toBe(true);
    expect(gameNameMatches("Cité d'argent", "silver")).toBe(true);
    expect(gameNameMatches("Brightwing", "")).toBe(true);
    expect(gameNameAliases("Brightwing")).toEqual(["Brightwing", "Luisaile"]);
  });

  it("translates roles", () => {
    expect(roleNameIn("Bruiser", "fr")).toBe("Bagarreur");
    expect(roleNameIn("Bruiser", "en")).toBe("Bruiser");
  });

  it("localizes hero and map names anywhere in a payload, nothing else", () => {
    const payload = {
      heroes: [{ heroId: "brightwing", heroName: "Brightwing", heroRole: "Healer", battletag: "Brightwing#1" }],
      matches: [{ mapName: "Sky Temple", players: [{ heroName: "Brightwing" }] }],
      total: 3,
      none: null,
    };
    const fr = localizeGameNames(payload, "fr");
    expect(fr.heroes[0]).toEqual({ heroId: "brightwing", heroName: "Luisaile", heroRole: "Healer", battletag: "Brightwing#1" });
    expect(fr.matches[0]).toEqual({ mapName: "Temple du Ciel", players: [{ heroName: "Luisaile" }] });
    expect(fr.total).toBe(3);
    expect(payload.heroes[0]!.heroName).toBe("Brightwing");
    expect(localizeGameNames(localizeGameNames(payload, "fr"), "en")).toEqual(payload);
  });
});
