import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import type Sharp from "sharp";
import { runImageJob } from "../images/queue.ts";
import {
  FileExistsError,
  FileTooLargeError,
  PRODUCT_PHOTO_MAX_BYTES,
  productPhotoKey,
  type ProductPhotoKind,
} from "../providers/file-keys.ts";
import type { FileStore } from "../providers/types.ts";

// Loaded through createRequire, not `import`, for the reason given in
// `prescriptions/file-check.ts` (a static import of sharp adds code to every page's first load).
const sharp = createRequire(import.meta.url)("sharp") as typeof Sharp;
sharp.concurrency(1); // see `images/queue.ts`: one image job at a time

/**
 * Staff product photos (Phase D, D11): the bytes decide the type (JPEG, PNG or WebP by magic
 * bytes), every image is decoded and re-encoded to WebP with all metadata dropped (EXIF
 * orientation is applied first), and the result is named by its own hash. Pure apart from the
 * file store calls below: no clock, no logging, error names only. The decode runs through the per-process image
 * queue (`images/queue.ts`); a full queue throws `ImageBusyError`. Callers use `processProductPhoto` and `storeProductPhoto` and nothing else.
 */
export { PRODUCT_PHOTO_MAX_BYTES };
export const PRODUCT_PHOTO_MAX_PIXELS = 25_000_000;
export const PRODUCT_PHOTO_MAX_SIDE = 1600;
export const PRODUCT_PHOTO_QUALITY = 85;
/** A slow decode or encode is cut off and refused as corrupt. */
const TIMEOUT_SECONDS = 5;

export type ProductPhotoError =
  "unsupported_type" | "too_large" | "too_many_pixels" | "animated" | "corrupt";
export type ProcessedPhoto = { webp: Uint8Array; width: number; height: number; sha8: string };

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) =>
  b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

/** JPEG, PNG or WebP from the first bytes (a PDF or anything else is not a photo). */
function isImage(b: Uint8Array): boolean {
  return (
    startsWith(b, [0xff, 0xd8, 0xff]) ||
    startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) ||
    (startsWith(b, ascii("RIFF")) && startsWith(b, ascii("WEBP"), 8))
  );
}

/**
 * Validates and re-encodes one uploaded photo: WebP q85, longest side at most 1600 px (never
 * enlarged), no metadata. A `photo` is flattened onto white; a `cutout` keeps its alpha.
 * Order: size, type, then (inside the image queue) pixel count (from the header, before any
 * decode), animation, re-encode. Throws `ImageBusyError` when the queue is full (retryable).
 */
export async function processProductPhoto(
  bytes: Uint8Array,
  kind: ProductPhotoKind,
): Promise<ProcessedPhoto | { error: ProductPhotoError }> {
  if (bytes.length > PRODUCT_PHOTO_MAX_BYTES) return { error: "too_large" };
  if (!isImage(bytes)) return { error: "unsupported_type" };
  return runImageJob(() => reencodePhoto(bytes, kind));
}

async function reencodePhoto(
  bytes: Uint8Array,
  kind: ProductPhotoKind,
): Promise<ProcessedPhoto | { error: ProductPhotoError }> {
  try {
    const options = { limitInputPixels: PRODUCT_PHOTO_MAX_PIXELS, failOn: "error" } as const;
    // `pages: 1` would make the frame count read as 1, so ask for it without that option.
    // The header read decodes nothing, so it runs without the pixel limit; our own check follows.
    const meta = await sharp(Buffer.from(bytes), {
      limitInputPixels: false,
      failOn: "error",
    }).metadata();
    if (!meta.width || !meta.height) return { error: "corrupt" };
    if (meta.width * meta.height > PRODUCT_PHOTO_MAX_PIXELS) return { error: "too_many_pixels" };
    if ((meta.pages ?? 1) > 1) return { error: "animated" };
    let image = sharp(Buffer.from(bytes), { ...options, pages: 1 }).rotate();
    if (kind === "photo") image = image.flatten({ background: "#ffffff" });
    const { data, info } = await image
      .resize(PRODUCT_PHOTO_MAX_SIDE, PRODUCT_PHOTO_MAX_SIDE, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .toColorspace("srgb")
      .webp({ quality: PRODUCT_PHOTO_QUALITY })
      .timeout({ seconds: TIMEOUT_SECONDS })
      .toBuffer({ resolveWithObject: true });
    // The stored file must fit the media route's read cap.
    if (data.length > PRODUCT_PHOTO_MAX_BYTES) return { error: "too_large" };
    const sha8 = createHash("sha256").update(data).digest("hex").slice(0, 8);
    return { webp: new Uint8Array(data), width: info.width, height: info.height, sha8 };
  } catch {
    return { error: "corrupt" };
  }
}

const sha256 = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/**
 * Writes the photo under `products/<slug>/`. `created` for a new key; `exists` when the key is
 * already stored with the same bytes (a repeat or a retried upload, judged by the SHA-256 of a
 * read-back, never by the key alone); `conflict` for the (astronomically rare) other bytes under
 * the same 8-digit name, which is never overwritten.
 */
export async function storeProductPhoto(
  files: FileStore,
  slug: string,
  photo: ProcessedPhoto,
  kind: ProductPhotoKind,
): Promise<{ key: string; result: "created" | "exists" | "conflict" }> {
  const key = productPhotoKey(slug, photo.sha8, kind);
  try {
    await files.put(key, photo.webp, "image/webp");
    return { key, result: "created" };
  } catch (e) {
    if (!(e instanceof FileExistsError)) throw e;
  }
  const stored = await files.get(key, { maxBytes: PRODUCT_PHOTO_MAX_BYTES });
  const same = stored !== null && sha256(stored.body) === sha256(photo.webp);
  return { key, result: same ? "exists" : "conflict" };
}

/**
 * The size of a stored photo, or null when the key holds nothing readable. Answers "is it there"
 * the same way the store does everywhere: null means absent, and a file over the cap is not ours.
 */
export async function storedPhotoSize(
  files: FileStore,
  key: string,
): Promise<{ width: number; height: number } | null> {
  let hit: Awaited<ReturnType<FileStore["get"]>>;
  try {
    hit = await files.get(key, { maxBytes: PRODUCT_PHOTO_MAX_BYTES });
  } catch (e) {
    if (e instanceof FileTooLargeError) return null;
    throw e;
  }
  if (!hit) return null;
  try {
    const { width, height, format } = await sharp(Buffer.from(hit.body)).metadata();
    return format === "webp" && width && height ? { width, height } : null;
  } catch {
    return null;
  }
}
