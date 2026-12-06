import { type UiParams, translateUi } from "~/utils/uiEn";

/** `$tr(…)` in templates: the text in the site's language (see utils/uiEn.ts). */
export default defineNuxtPlugin((nuxtApp) => {
  const { locale } = useAppLocale();
  nuxtApp.vueApp.config.globalProperties.$tr = (french: string, params?: UiParams) =>
    translateUi(french, locale.value, params);
});
