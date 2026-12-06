import { formatHeroRole } from "~/composables/useFormat";

/** `formatHeroRole` in the site's language: `const roleName = useHeroRoleName(); roleName(hero.heroRole)`. */
export function useHeroRoleName() {
  const { locale } = useAppLocale();
  return (role: string | null) => formatHeroRole(role, locale.value);
}
