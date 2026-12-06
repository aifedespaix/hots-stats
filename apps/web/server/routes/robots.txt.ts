import { robotsTxt } from "~/utils/seo";

export default defineEventHandler((event) => {
  const config = useRuntimeConfig(event);
  setHeader(event, "Content-Type", "text/plain; charset=utf-8");
  setHeader(event, "Cache-Control", "public, max-age=3600");
  return robotsTxt(config.public.siteUrl as string, config.public.siteIndexable !== false);
});
