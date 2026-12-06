/**
 * Fetch for the unauthenticated, community-wide `/public/*` API. Unlike
 * useApiFetch it sends no cookie and injects neither the header's game-mode
 * filter nor the account selection: a public page must render the same HTML
 * for every visitor (and for crawlers), whatever their local filters.
 */
export function usePublicApi<T>(
  url: MaybeRefOrGetter<string>,
  opts: { query?: MaybeRefOrGetter<Record<string, unknown>> } = {},
) {
  const config = useRuntimeConfig();
  return withLocalizedNames(
    useFetch<T>(() => toValue(url), {
      baseURL: config.public.apiBase as string,
      query: computed(() => toValue(opts.query) ?? {}),
    }),
  );
}
