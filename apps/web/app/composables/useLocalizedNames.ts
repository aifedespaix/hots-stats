import { localizeGameNames } from "~/utils/gameNames";

/**
 * Re-exposes a `useFetch` result with its `data` in the site's language: hero
 * and map names are translated on the way out (see localizeGameNames), and
 * follow a language switch without refetching. Still awaitable, like the
 * original (`const { data } = await useApiFetch(...)` keeps working).
 */
export function withLocalizedNames<R extends { data: Ref<unknown>; then: PromiseLike<unknown>["then"] }>(result: R): R {
  const { locale } = useAppLocale();
  const data = computed(() => localizeGameNames(result.data.value, locale.value));
  const localized = { ...result, data } as unknown as R;
  return Object.assign(
    Promise.resolve(result).then(() => localized),
    localized,
  ) as unknown as R;
}
