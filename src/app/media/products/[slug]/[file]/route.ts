import { connection } from "next/server";
import { Slug } from "@/server/catalogue/schema";
import { getDeps } from "@/server/deps";
import { HttpError, withErrors } from "@/server/http";
import {
  FileTooLargeError,
  PRODUCT_PHOTO_FILE,
  PRODUCT_PHOTO_MAX_BYTES,
  isProductPhotoKey,
} from "@/server/providers/file-keys";

type Ctx = { params: Promise<{ slug: string; file: string }> };

/**
 * `GET /media/products/[slug]/[file]` (public): a staff-uploaded product photo, read from the
 * file store. `slug` must be a `Slug` and `file` `(cutout-)<sha8>.webp`, so the key is always
 * `products/<slug>/<file>`: no other prefix (`rx/`, `rx-staging/`) can be named. The name is the
 * content's hash, so the answer never changes: `immutable`, one year. 404 for anything else,
 * `no-store` so an upload that follows is seen at once. `next/image` fetches this path too; there
 * is no `images.localPatterns`, so this route and the `MediaSrc` regex are the whole gate.
 */
export const GET = withErrors(async (_req, ctx: Ctx) => {
  await connection();
  const { slug, file } = await ctx.params;
  if (!Slug.safeParse(slug).success || !PRODUCT_PHOTO_FILE.test(file)) {
    throw new HttpError(404, "not_found");
  }
  const key = `products/${slug}/${file}`;
  if (!isProductPhotoKey(key)) throw new HttpError(404, "not_found");
  // An object over the cap cannot come from the pipeline; treat it as absent, not a 500.
  const hit = await getDeps()
    .files.get(key, { maxBytes: PRODUCT_PHOTO_MAX_BYTES })
    .catch((e: unknown) => {
      if (e instanceof FileTooLargeError) return null;
      throw e;
    });
  if (!hit) throw new HttpError(404, "not_found");
  return new Response(Buffer.from(hit.body), {
    headers: {
      "Content-Type": "image/webp",
      "Cache-Control": "public, max-age=31536000, immutable",
      // H16 m14: Vercel's CDN keeps a function's response only on a CDN directive (`max-age` is
      // the browser's), so without this every direct hit ran the function and a Blob read. The
      // URL carries the content hash, so it never changes under the same name.
      "CDN-Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
