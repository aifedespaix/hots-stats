import { type UiParams, translateUi } from "~/utils/uiEn";

/** `$tr` for script code: `const tr = useT(); const label = computed(() => tr(…))`. */
export function useT() {
  const { locale } = useAppLocale();
  return (french: string, params?: UiParams) => translateUi(french, locale.value, params);
}
