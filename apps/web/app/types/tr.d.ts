export {};

declare module "vue" {
  interface ComponentCustomProperties {
    /** The French text of a template, in the site's language. */
    $tr: (french: string, params?: Record<string, string | number>) => string;
  }
}
