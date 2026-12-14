/**
 * Shared by every FileStore: the key rule and the size cap. Keys are built by our own code
 * (`rx/<userIdHex>/<rxIdHex>.webp`, `rx-staging/<userIdHex>/<stagingId>`), never from user input,
 * but every provider still checks them so a bug can never write outside its folder or bucket.
 */
const SAFE_KEY = /^[a-z-]+(\/[A-Za-z0-9_-]+)+(\.(webp|pdf))?$/;

/** Throws unless the key is a lowercase prefix, then segments of [A-Za-z0-9_-], then an optional .webp or .pdf. */
export function assertSafeKey(key: string): void {
  if (!SAFE_KEY.test(key)) throw new Error("unsafe file key");
}

/**
 * Product photos (Phase D, D11): `products/<slug>/<sha8>.webp` for a photo and
 * `products/<slug>/cutout-<sha8>.webp` for the cutout, `<sha8>` the first 8 hex digits of the
 * SHA-256 of the stored WebP, so a key names its content and never changes. The one prefix the
 * public media route (`/media/products/...`) serves; `rx/` and `rx-staging/` never are.
 */
export type ProductPhotoKind = "photo" | "cutout";
/** The most a product photo may be, uploaded or stored (4 MiB). Here so the media route need not load sharp. */
export const PRODUCT_PHOTO_MAX_BYTES = 4_194_304;
/** The file part of a product photo key; the media route checks it before building a key. */
export const PRODUCT_PHOTO_FILE = /^(?:cutout-)?[0-9a-f]{8}\.webp$/;
const PRODUCT_PHOTO_KEY = /^products\/[a-z0-9]+(?:-[a-z0-9]+)*\/(?:cutout-)?[0-9a-f]{8}\.webp$/;

export function productPhotoKey(slug: string, sha8: string, kind: ProductPhotoKind): string {
  return `products/${slug}/${kind === "cutout" ? "cutout-" : ""}${sha8}.webp`;
}

export function isProductPhotoKey(key: string): boolean {
  return PRODUCT_PHOTO_KEY.test(key);
}

/** The public path of a stored product photo: `/media/<key>`. */
export function mediaSrcFor(key: string): string {
  return `/media/${key}`;
}

/** The only folders a store can be listed by (`FileStore.list`): never a user's own folder. */
const LIST_PREFIXES = new Set(["rx/", "rx-staging/"]);

/** Throws unless `p` is exactly `rx/` or `rx-staging/`. */
export function assertListPrefix(p: string): void {
  if (!LIST_PREFIXES.has(p)) throw new Error("unsupported list prefix");
}

/** Throws unless `n` is a whole number from 1 to 1000 (Vercel Blob's page cap). */
export function assertListLimit(n: number): void {
  if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Error("list limit must be 1 to 1000");
}

/**
 * One sorted page for the memory and local stores: keys after `cursor` (the last key of the
 * previous page), at most `limit`. A full page returns its last key as the cursor, so the end
 * is a short (possibly empty) page with a null cursor.
 */
export function pageOfSortedKeys(
  sorted: string[],
  cursor: string | null,
  limit: number,
): { keys: string[]; cursor: string | null } {
  const keys = sorted.filter((k) => cursor === null || k > cursor).slice(0, limit);
  return { keys, cursor: keys.length === limit ? keys[keys.length - 1]! : null };
}

/**
 * The only content types a store keeps: the re-encoded image, the PDF, and raw staging bytes.
 * Read handlers set their own Content-Type from the prescription record, never the stored one.
 */
const STORED_TYPES = new Set(["image/webp", "application/pdf", "application/octet-stream"]);

export function assertStoredType(contentType: string): void {
  if (!STORED_TYPES.has(contentType)) throw new Error("unsupported stored content type");
}

/** A read with no `maxBytes` is still bounded: 8 MiB, the prescription file cap (RX_MAX_BYTES, pinned by test). */
export const DEFAULT_MAX_READ_BYTES = 8_388_608;

/**
 * A put to a key that already exists. Keys are built from fresh ids, so this is a bug or a retry,
 * and silently replacing the bytes behind a reviewed prescription would be worse than failing.
 * Note for callers (R4, R5): the Blob SDK retries a put internally, so a put whose first attempt
 * landed but whose response was lost comes back as FileExistsError. Treat it as success only after
 * reading the key back and checking its SHA-256, or retry with a new id.
 */
export class FileExistsError extends Error {
  constructor() {
    super("a file already exists at this key");
    this.name = "FileExistsError";
  }
}

export class FileTooLargeError extends Error {
  constructor() {
    super("file is larger than the allowed size");
    this.name = "FileTooLargeError";
  }
}

/** Reads a stream into one array, cancelling it and throwing FileTooLargeError once past `maxBytes`. */
export async function readStreamCapped(
  stream: ReadableStream<Uint8Array>,
  maxBytes = DEFAULT_MAX_READ_BYTES,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new FileTooLargeError();
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export function assertWithinCap(byteLength: number, maxBytes = DEFAULT_MAX_READ_BYTES): void {
  if (byteLength > maxBytes) throw new FileTooLargeError();
}
