import { brotliCompressSync, constants, gzipSync } from "node:zlib";

/**
 * Compresses server-rendered HTML (brotli, else gzip) when the browser accepts
 * it. Static files are pre-compressed at build time (`compressPublicAssets`),
 * but Nitro sends SSR pages as-is: a hero page is ~140 KB of HTML + payload,
 * ~20 KB compressed. A proxy in front that compresses too (Cloudflare,
 * Traefik's compress middleware) leaves an already-encoded response alone.
 */
const MIN_BYTES = 1024;

export default defineNitroPlugin((nitroApp) => {
  nitroApp.hooks.hook("render:response", (response, { event }) => {
    // Prerendered files (the landing) are written to disk: never encode them.
    if (import.meta.prerender) return;
    if (typeof response.body !== "string" || response.body.length < MIN_BYTES) return;
    const headers = (response.headers ??= {});
    const type = String(headers["content-type"] ?? headers["Content-Type"] ?? "");
    if (!type.includes("text/html") || headers["content-encoding"]) return;

    const accepted = getRequestHeader(event, "accept-encoding") ?? "";
    let encoding: "br" | "gzip" | null = null;
    if (/\bbr\b/.test(accepted)) encoding = "br";
    else if (/\bgzip\b/.test(accepted)) encoding = "gzip";

    headers.vary = headers.vary ? `${headers.vary}, Accept-Encoding` : "Accept-Encoding";
    if (!encoding) return;
    const input = Buffer.from(response.body, "utf8");
    // Brotli quality 5: most of the size win for a few ms per page.
    response.body =
      encoding === "br"
        ? brotliCompressSync(input, { params: { [constants.BROTLI_PARAM_QUALITY]: 5 } })
        : gzipSync(input, { level: 6 });
    headers["content-encoding"] = encoding;
  });
});
