import { limitStaff, requireStaff } from "@/server/admin/guard";
import {
  PRODUCT_PHOTO_MAX_BYTES,
  processProductPhoto,
  storeProductPhoto,
} from "@/server/catalogue/photos";
import { slugParam } from "@/server/catalogue/slug-param";
import { getDeps } from "@/server/deps";
import { ImageBusyError } from "@/server/images/queue";
import { HttpError, jsonResponse, readCappedBytes, withErrors } from "@/server/http";
import { mediaSrcFor } from "@/server/providers/file-keys";
import { assertSameOrigin } from "@/server/security/origin";

/** `busy` (the image queue is full) clears in seconds; the same value as the prescription routes. */
const BUSY_RETRY_AFTER_SEC = 5;

type Ctx = { params: Promise<{ slug: string }> };

const ERROR_STATUS = {
  unsupported_type: 415,
  too_large: 413,
  too_many_pixels: 400,
  animated: 400,
  corrupt: 400,
} as const;

/**
 * `POST /api/admin/products/[slug]/photos?kind=photo|cutout` (`kind` is required; capability `products.edit`, Origin
 * checked, 300 staff mutations an hour): the raw image bytes (JPEG, PNG or WebP, at most 4 MiB,
 * 25 MP). The file is re-encoded to WebP and stored under `products/<slug>/` (the slug need not
 * name an existing product: the add-product form uploads first). 201 `{ image: { src, width,
 * height } }`; 200 for a file that is already stored; 400 `invalid_request` (slug, or a missing or unknown kind),
 * `invalid_file` (empty), `too_many_pixels`, `animated`, `corrupt`; 413 `payload_too_large`
 * (checked from the declared length and the stream before any decode); 415 `unsupported_type`;
 * 409 `conflict`; 503 `busy` with `Retry-After: 5` (the image queue is full: retry); 401; 403; 429. Nothing references the file until `PUT .../images` or the
 * product create runs, so no product changes, no audit row and no revalidation here.
 */
export const POST = withErrors<[Ctx]>(async (req, ctx) => {
  assertSameOrigin(req);
  const staff = await requireStaff(req, "products.edit");
  const now = getDeps().now();
  await limitStaff(staff, "mutate", now);
  const slug = await slugParam(ctx);
  // Required: a missing kind is a 400, never a silent "photo" (a cutout stored as a photo is wrong).
  const kind = new URL(req.url).searchParams.get("kind");
  if (kind !== "photo" && kind !== "cutout") throw new HttpError(400, "invalid_request");

  const bytes = await readCappedBytes(req, PRODUCT_PHOTO_MAX_BYTES);
  if (bytes.byteLength === 0) throw new HttpError(400, "invalid_file");
  let photo: Awaited<ReturnType<typeof processProductPhoto>>;
  try {
    photo = await processProductPhoto(bytes, kind);
  } catch (e) {
    if (e instanceof ImageBusyError) throw new HttpError(503, "busy", BUSY_RETRY_AFTER_SEC);
    throw e;
  }
  if ("error" in photo) {
    throw new HttpError(
      ERROR_STATUS[photo.error],
      photo.error === "too_large" ? "payload_too_large" : photo.error,
    );
  }
  const stored = await storeProductPhoto(getDeps().files, slug, photo, kind);
  if (stored.result === "conflict") throw new HttpError(409, "conflict");
  return jsonResponse(
    { image: { src: mediaSrcFor(stored.key), width: photo.width, height: photo.height } },
    { status: stored.result === "created" ? 201 : 200 },
  );
});
