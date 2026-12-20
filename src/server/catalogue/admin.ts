/**
 * Staff edits of products and categories (Phase D, task D10). With `catalogue/seed.ts`, which only
 * inserts documents that are missing (ruling R20), this is the one writer of `products` and
 * `categories`. Each edit and its audit row commit in one transaction. The route calls
 * `revalidateCatalogue()` after an `ok` result, never before (`src/server/**` stays framework-free).
 * A placed order keeps its own line snapshot, so no edit here reaches an order. Server only.
 */
import { isDeepStrictEqual } from "node:util";
import { MongoServerError, type Filter } from "mongodb";
import { z } from "zod";
import { findSlugClaims, findStaffCopyClaims, hasInvisibleChars } from "../../lib/claims.ts";
import { MAX_MRP_PAISE, mrpNeedsConfirm, packNeedsConfirm } from "../admin/rules.ts";
import type { StaffContext } from "../admin/guard.ts";
import { appendAudit } from "../audit.ts";
import { getDb } from "../db/client.ts";
import { withTransaction } from "../db/transaction.ts";
import type { FileStore } from "../providers/types.ts";
import { CATEGORIES_COLLECTION, PRODUCTS_COLLECTION } from "./collections.ts";
import { placeholderImages } from "./placeholder.ts";
import { storedPhotoSize } from "./photos.ts";
import { DEFAULT_MRP_PAISE, MIN_MRP_PAISE, readPack, saleUnit } from "./pricing.ts";
import {
  CATEGORY_SLUGS,
  CategoryStatus,
  CompositionItem,
  type Category,
  type CategorySlug,
  ImageSource,
  MediaSrc,
  Product as ProductSchema,
  type Product,
  type ProductImage,
  Schedule,
  Slug,
} from "./schema.ts";

const products = async () => (await getDb()).collection<Product>(PRODUCTS_COLLECTION);
/**
 * `guardRev` is bumped by every write that decides whether a live shelf may be left empty (a
 * product leaving a category, a category going live), so two of them at once write the same
 * document, conflict, and the retry sees the other's result. Readers project the fields they
 * need and never return it.
 */
type CategoryDoc = Category & { guardRev?: number };
const categories = async () => (await getDb()).collection<CategoryDoc>(CATEGORIES_COLLECTION);

/** One line of the staff product list, with what the edit form shows. `thumb` is the cutout, else the first photo. */
export type StaffProductRow = {
  slug: string;
  name: string;
  packLabel: string;
  composition: Product["composition"];
  dosageForm: string;
  category: CategorySlug;
  mrpPaise: number;
  mrpSource: Product["mrpSource"];
  /** Our price for one pack as sold, or null while the label cannot be read (not on sale). */
  sellingPaise: number | null;
  imageSource: ImageSource;
  /** True while the photos are not Aarvion's own (`imageSource !== "aarvion"`). */
  needsPhotoSwap: boolean;
  active: boolean;
  thumb: ProductImage;
  /** ISO time; the edit form sends it back as `expectedUpdatedAt`. */
  updatedAt: string;
};

/** The row plus the photos' page's data. */
export type StaffProductDetail = StaffProductRow & {
  schedule: Product["schedule"];
  rxRequired: boolean;
  images: ProductImage[];
  /** The transparent cutout, or null; the photo editor shows and replaces it. */
  cutout: ProductImage | null;
};

function toRow(p: Product): StaffProductRow {
  return {
    slug: p.slug,
    name: p.name,
    packLabel: p.packLabel,
    composition: p.composition,
    dosageForm: p.dosageForm,
    category: p.category,
    mrpPaise: p.mrpPaise,
    mrpSource: p.mrpSource,
    sellingPaise: readPack(p.packLabel) ? saleUnit(p).unitPaise : null,
    imageSource: p.imageSource,
    needsPhotoSwap: p.imageSource !== "aarvion",
    active: p.active,
    thumb: p.cutout ?? p.images[0]!,
    updatedAt: p.updatedAt.toISOString(),
  };
}

function toDetail(p: Product): StaffProductDetail {
  return {
    ...toRow(p),
    schedule: p.schedule,
    rxRequired: p.rxRequired,
    images: p.images,
    cutout: p.cutout ?? null,
  };
}

const flag = z.enum(["1", "0"]).transform((v) => v === "1");
/** The list's query string: `needsPhotoSwap=1`, `category=<slug>`, `active=0|1`; each optional. */
export const ProductListQuery = z.strictObject({
  needsPhotoSwap: flag.optional(),
  category: z.enum(CATEGORY_SLUGS).optional(),
  active: flag.optional(),
});
export type ProductListQuery = z.infer<typeof ProductListQuery>;

/** Every product, inactive ones included, in shelf order (`sortOrder`, then name). */
export async function listProductsForStaff(
  f: { needsPhotoSwap?: boolean; category?: CategorySlug; active?: boolean } = {},
): Promise<StaffProductRow[]> {
  const filter: Filter<Product> = {};
  if (f.needsPhotoSwap !== undefined) {
    filter.imageSource = f.needsPhotoSwap ? { $ne: "aarvion" } : "aarvion";
  }
  if (f.category !== undefined) filter.category = f.category;
  if (f.active !== undefined) filter.active = f.active;
  const docs = await (await products()).find(filter).sort({ sortOrder: 1, name: 1 }).toArray();
  return docs.map(toRow);
}

export async function getProductForStaff(slug: string): Promise<StaffProductDetail | null> {
  const doc = await (await products()).findOne({ slug });
  return doc ? toDetail(doc) : null;
}

/**
 * Staff text is stored as typed, so it may not hold a character that draws nothing (zero-width
 * and format characters, variation selectors, Hangul fillers: `hasInvisibleChars`): a 400
 * `invalid_request`. They have no use in a name or a pack label and are how a banned word is
 * disguised (the screening also looks past them, as a second line).
 */
const plain = (s: string) => !hasInvisibleChars(s);
const text = (max: number) => z.string().trim().min(1).max(max).refine(plain);
/** A composition line: both parts plain (`CompositionItem` is shared with the seed, which stays as is). */
const StaffCompositionItem = CompositionItem.refine(
  (c) => plain(c.ingredient) && plain(c.strength),
);

/**
 * True when any of `texts` makes a claim the store must not make (legal ruling, Drugs and Magic
 * Remedies Act): `BANNED_CLAIMS` plus `THERAPEUTIC_CLAIMS` ("cures", "heals", "100%", "best
 * price" and the rest), after normalising the text (NFKC, no zero-width characters or soft
 * hyphens). Every admin write of staff-edited, shopper-visible text calls this (product copy,
 * category name); the refusal is `claims_not_allowed` and nothing is written.
 */
export function hasBannedClaims(texts: readonly (string | null | undefined)[]): boolean {
  return findStaffCopyClaims(texts).length > 0;
}

/**
 * Strict: any other field (photos, slug, schedule, sortOrder) is a 400. `expectedUpdatedAt` is the
 * `updatedAt` the screen was showing; an MRP change of more than 25%, or a label that changes the strips or tablets in a pack, also needs
 * `confirmLargeMrpChange`. The key order is the order `fields` lists changes in the audit row.
 */
export const ProductEditBody = z.strictObject({
  expectedUpdatedAt: z.iso.datetime(),
  name: text(80).optional(),
  composition: z.array(StaffCompositionItem).min(1).max(6).optional(),
  dosageForm: text(40).optional(),
  packLabel: text(40).optional(),
  mrpPaise: z.int().min(MIN_MRP_PAISE).max(MAX_MRP_PAISE).optional(),
  category: z.enum(CATEGORY_SLUGS).optional(),
  active: z.boolean().optional(),
  confirmLargeMrpChange: z.boolean().optional(),
});
export type ProductEditBody = z.infer<typeof ProductEditBody>;

const EDITABLE = [
  "name",
  "composition",
  "dosageForm",
  "packLabel",
  "mrpPaise",
  "category",
  "active",
] as const;

export type UpdateProductResult =
  | { ok: true; row: StaffProductDetail }
  | {
      ok: false;
      error:
        | "not_found"
        | "stale"
        | "confirm_required"
        | "no_change"
        | "claims_not_allowed"
        | "pack_unreadable"
        | "last_active_product";
    };

/** The alt text `resolveImages` writes, for the photos `p` already has under a new `name`. */
function renamedImages(p: Product, name: string): Pick<Product, "images" | "cutout"> {
  return {
    images: p.images.map((img, k) => ({
      ...img,
      alt: `${name} pack, photo ${k + 1} of ${p.images.length}`,
    })),
    cutout: p.cutout ? { ...p.cutout, alt: `${name} pack` } : p.cutout,
  };
}

/**
 * Applies the fields of `body` that differ from the stored product. An MRP sets `mrpSource:
 * "admin"`. A pack label that names a strip
 * but not its count (`readPack`) is `pack_unreadable`: the sale unit comes from it. The write matches `{ slug, updatedAt: expectedUpdatedAt }`, so an edit from a stale
 * screen (or the loser of two at once) is `stale`; nothing is written or audited for a refusal.
 * The audit row `product.update` carries the slug, the changed field names, for an MRP its old
 * and new value (paise), for a pack label both labels, and for a visibility change the new `active` value; never the copy itself. Deactivating a product, or moving it to another
 * category, is refused (`last_active_product`) when it is the last active product of a `live`
 * category, so a live shelf is never left empty; the check runs in the write's transaction, which
 * also bumps the category's `guardRev`, so two such edits at once conflict and the retried loser
 * is refused.
 */
export async function updateProduct(i: {
  slug: string;
  body: ProductEditBody;
  staff: StaffContext;
  now: Date;
}): Promise<UpdateProductResult> {
  const { body } = i;
  const expected = new Date(body.expectedUpdatedAt);
  const col = await products();
  const current = await col.findOne({ slug: i.slug });
  if (!current) return { ok: false, error: "not_found" };
  if (current.updatedAt.getTime() !== expected.getTime()) return { ok: false, error: "stale" };

  const changed = EDITABLE.filter(
    (k) => body[k] !== undefined && !isDeepStrictEqual(body[k], current[k]),
  );
  if (changed.length === 0) return { ok: false, error: "no_change" };

  // Only the text staff changed is screened: a legacy value is not re-judged by an MRP edit.
  const typed = changed.flatMap((k) =>
    k === "name" || k === "dosageForm" || k === "packLabel"
      ? [body[k]]
      : k === "composition"
        ? body.composition!.flatMap((c) => [c.ingredient, c.strength])
        : [],
  );
  if (hasBannedClaims(typed)) return { ok: false, error: "claims_not_allowed" };
  if (changed.includes("packLabel") && !readPack(body.packLabel!)) {
    return { ok: false, error: "pack_unreadable" };
  }

  const mrpChanged = changed.includes("mrpPaise");
  const packChanged = changed.includes("packLabel");
  if (
    !body.confirmLargeMrpChange &&
    ((mrpChanged && mrpNeedsConfirm(current.mrpPaise, body.mrpPaise!)) ||
      (packChanged && packNeedsConfirm(current.packLabel, body.packLabel!)))
  ) {
    return { ok: false, error: "confirm_required" };
  }

  // A new `updatedAt` that always differs from the one the screen holds.
  const updatedAt =
    i.now.getTime() > current.updatedAt.getTime()
      ? i.now
      : new Date(current.updatedAt.getTime() + 1);
  const set: Partial<Product> = { updatedAt };
  for (const k of changed) Object.assign(set, { [k]: body[k] });
  if (mrpChanged) set.mrpSource = "admin";
  // The alt text names the product, so a rename rewrites it (the photos themselves stay).
  if (changed.includes("name")) Object.assign(set, renamedImages(current, body.name!));

  // The product leaves the shelf of its current category when it is made inactive or moved.
  const leavesShelf =
    current.active &&
    (changed.includes("category") || (changed.includes("active") && !body.active));
  let lastActive = false;
  const written = await withTransaction(async (session) => {
    lastActive = false;
    if (leavesShelf) {
      // Written whatever its status, so a concurrent `updateCategory` to live conflicts too.
      const cat = await (
        await categories()
      ).findOneAndUpdate(
        { slug: current.category },
        { $inc: { guardRev: 1 } },
        { session, returnDocument: "before" },
      );
      if (cat?.status === "live") {
        const others = await col.countDocuments(
          { category: current.category, active: true, slug: { $ne: i.slug } },
          { session, limit: 1 },
        );
        if (others === 0) {
          lastActive = true;
          return false;
        }
      }
    }
    const res = await col.updateOne(
      { slug: i.slug, updatedAt: expected },
      { $set: set },
      { session },
    );
    if (res.matchedCount === 0) return false;
    await appendAudit(
      {
        at: i.now,
        action: "product.update",
        actor: i.staff.actor,
        target: { type: "product", id: i.slug },
        meta: {
          slug: i.slug,
          fields: changed.join(","),
          ...(mrpChanged ? { mrpFrom: current.mrpPaise, mrpTo: body.mrpPaise! } : {}),
          // The label sets the strips and so the price: the trail names both (screened text, no person).
          ...(packChanged ? { packFrom: current.packLabel, packTo: body.packLabel! } : {}),
          // So the trail can say hidden or shown, not only that visibility changed.
          ...(changed.includes("active") ? { active: body.active! } : {}),
        },
      },
      { session },
    );
    return true;
  });
  if (!written) return { ok: false, error: lastActive ? "last_active_product" : "stale" };
  return { ok: true, row: toDetail({ ...current, ...set }) };
}

/**
 * The photos of one product, from files already uploaded (`POST .../photos`). Every `src` is a
 * `/media/products/<slug>/` path; `cutout` is a `cutout-` file or null. Strict: alt text is made
 * here, never taken from the client. `expectedUpdatedAt` guards against a stale screen.
 */
export const ImagesBody = z.strictObject({
  expectedUpdatedAt: z.iso.datetime(),
  images: z
    .array(MediaSrc)
    .min(1)
    .max(6)
    .refine((a) => new Set(a).size === a.length),
  cutout: MediaSrc.nullable(),
  imageSource: ImageSource,
});
export type ImagesBody = z.infer<typeof ImagesBody>;

export type SetImagesResult =
  | { ok: true; row: StaffProductDetail }
  | { ok: false; error: "not_found" | "stale" | "invalid_image" | "image_missing" };

const isCutoutFile = (src: string) => src.split("/").pop()!.startsWith("cutout-");

/**
 * Checks `photos` and `cutout` against the product's own folder and the file store, and builds
 * their `ProductImage`s: width and height from the stored file, alt "<name> pack, photo i of N"
 * and "<name> pack". `invalid_image`: a path of another product, a cutout among the photos or a
 * photo as the cutout. `image_missing`: not (or no longer) in the store.
 */
async function resolveImages(i: {
  files: FileStore;
  slug: string;
  name: string;
  photos: readonly string[];
  cutout: string | null;
}): Promise<
  | { ok: true; images: ProductImage[]; cutout: ProductImage | null }
  | { ok: false; error: "invalid_image" | "image_missing" }
> {
  const prefix = `/media/products/${i.slug}/`;
  if (
    !i.photos.every((s) => s.startsWith(prefix) && !isCutoutFile(s)) ||
    (i.cutout !== null && !(i.cutout.startsWith(prefix) && isCutoutFile(i.cutout)))
  ) {
    return { ok: false, error: "invalid_image" };
  }
  const srcs = [...i.photos, ...(i.cutout ? [i.cutout] : [])];
  // `/media/<key>` → the file store key.
  const sizes = await Promise.all(
    srcs.map((src) => storedPhotoSize(i.files, src.slice("/media/".length))),
  );
  if (sizes.some((s) => s === null)) return { ok: false, error: "image_missing" };
  const image = (k: number, alt: string): ProductImage => ({
    src: srcs[k]!,
    width: sizes[k]!.width,
    height: sizes[k]!.height,
    alt,
  });
  return {
    ok: true,
    images: i.photos.map((_, k) =>
      image(k, `${i.name} pack, photo ${k + 1} of ${i.photos.length}`),
    ),
    cutout: i.cutout ? image(i.photos.length, `${i.name} pack`) : null,
  };
}

/**
 * Replaces a product's photos, cutout and image source. A `src` of another product's folder, a
 * cutout among the photos (or a photo as the cutout) is `invalid_image`; one that is not in the
 * file store is `image_missing`. Width and height come from the stored file, alt text is
 * "<name> pack, photo i of N" and "<name> pack". Writes `product.photos` (slug, count, whether
 * there is a cutout, the image source; never a path), and nothing for a refusal.
 */
export async function setProductImages(i: {
  slug: string;
  body: ImagesBody;
  files: FileStore;
  staff: StaffContext;
  now: Date;
}): Promise<SetImagesResult> {
  const { body } = i;
  const expected = new Date(body.expectedUpdatedAt);
  const col = await products();
  const current = await col.findOne({ slug: i.slug });
  if (!current) return { ok: false, error: "not_found" };
  if (current.updatedAt.getTime() !== expected.getTime()) return { ok: false, error: "stale" };

  const resolved = await resolveImages({
    files: i.files,
    slug: i.slug,
    name: current.name,
    photos: body.images,
    cutout: body.cutout,
  });
  if (!resolved.ok) return resolved;
  const photos = body.images;

  const set: Partial<Product> = {
    images: resolved.images,
    cutout: resolved.cutout,
    imageSource: body.imageSource,
    updatedAt:
      i.now.getTime() > current.updatedAt.getTime()
        ? i.now
        : new Date(current.updatedAt.getTime() + 1),
  };
  const written = await withTransaction(async (session) => {
    const res = await col.updateOne(
      { slug: i.slug, updatedAt: expected },
      { $set: set },
      { session },
    );
    if (res.matchedCount === 0) return false;
    await appendAudit(
      {
        at: i.now,
        action: "product.photos",
        actor: i.staff.actor,
        target: { type: "product", id: i.slug },
        meta: {
          slug: i.slug,
          count: photos.length,
          cutout: body.cutout !== null,
          imageSource: body.imageSource,
        },
      },
      { session },
    );
    return true;
  });
  if (!written) return { ok: false, error: "stale" };
  return { ok: true, row: toDetail({ ...current, ...set }) };
}

/**
 * A new product, always created inactive: staff review it, then switch it on with `PATCH
 * active: true` (so a public page never appears half-checked). The photos come from
 * `POST .../photos` under the same slug first, or none at all on `imageSource: "placeholder"`,
 * which shows the shared placeholder pack (`placeholder.ts`). `mrpPaise: null` means "unknown": the default
 * (₹404, `mrpSource: "default"`); a number is `mrpSource: "admin"`. Strict: `active`,
 * `sortOrder` and `internalNotes` are not the client's to set.
 */
export const ProductCreateBody = z
  .strictObject({
    slug: Slug,
    name: text(80),
    familySlug: Slug,
    variantLabel: z.string().trim().min(1).max(20).refine(plain).nullable(),
    category: z.enum(CATEGORY_SLUGS),
    composition: z.array(StaffCompositionItem).min(1).max(6),
    dosageForm: text(40),
    packLabel: text(40),
    mrpPaise: z.int().min(MIN_MRP_PAISE).max(MAX_MRP_PAISE).nullable(),
    schedule: Schedule,
    rxRequired: z.boolean(),
    manufacturer: z.string().trim().min(1).max(120).refine(plain).nullable(),
    marketer: text(120),
    images: z
      .array(MediaSrc)
      .max(6)
      .refine((a) => new Set(a).size === a.length),
    cutout: MediaSrc.nullable(),
    imageSource: ImageSource,
  })
  .refine((b) => b.images.length > 0 || (b.imageSource === "placeholder" && b.cutout === null), {
    path: ["images"],
  });
export type ProductCreateBody = z.infer<typeof ProductCreateBody>;

export type CreateProductResult =
  | { ok: true; row: StaffProductDetail }
  | {
      ok: false;
      error:
        | "slug_taken"
        | "image_missing"
        | "invalid_image"
        | "rx_rule"
        | "claims_not_allowed"
        | "pack_unreadable";
    };

/**
 * Adds the product and its `product.create` audit row in one transaction. Refusals, before any
 * write: `claims_not_allowed` (the slug or family slug has therapeutic wording; any copy field
 * has a banned or therapeutic claim), `rx_rule`, `pack_unreadable` (`readPack`), `slug_taken` (found up front, or by the unique
 * index when two creates race), then the photo checks of `resolveImages`.
 *
 * The row is inactive (`active: false`) with `internalNotes` null. `sortOrder` is the highest
 * plus one, read inside the transaction. `Product.parse` runs first, so nothing the read side
 * cannot parse is stored. The audit row holds the slug, category, MRP and its source, never the
 * copy.
 */
export async function createProduct(i: {
  body: ProductCreateBody;
  files: FileStore;
  staff: StaffContext;
  now: Date;
}): Promise<CreateProductResult> {
  const { body } = i;
  // The slug and family slug are shopper-visible too (the URL): therapeutic wording only.
  if (
    findSlugClaims([body.slug, body.familySlug]).length > 0 ||
    hasBannedClaims([
      body.name,
      body.variantLabel,
      body.dosageForm,
      body.packLabel,
      body.manufacturer,
      body.marketer,
      ...body.composition.flatMap((c) => [c.ingredient, c.strength]),
    ])
  ) {
    return { ok: false, error: "claims_not_allowed" };
  }
  if ((body.schedule === "H" || body.schedule === "H1") && !body.rxRequired) {
    return { ok: false, error: "rx_rule" };
  }
  if (!readPack(body.packLabel)) return { ok: false, error: "pack_unreadable" };
  const col = await products();
  if (await col.findOne({ slug: body.slug }, { projection: { _id: 1 } })) {
    return { ok: false, error: "slug_taken" };
  }
  // No photo is allowed only on the shared placeholder pack (the schema checks that).
  const resolved =
    body.images.length > 0
      ? await resolveImages({
          files: i.files,
          slug: body.slug,
          name: body.name,
          photos: body.images,
          cutout: body.cutout,
        })
      : ({ ok: true, ...placeholderImages(body.name) } as const);
  if (!resolved.ok) return resolved;

  const mrpSource = body.mrpPaise === null ? "default" : "admin";
  const build = (sortOrder: number) =>
    ProductSchema.parse({
      slug: body.slug,
      name: body.name,
      familySlug: body.familySlug,
      variantLabel: body.variantLabel,
      category: body.category,
      composition: body.composition,
      dosageForm: body.dosageForm,
      packLabel: body.packLabel,
      mrpPaise: body.mrpPaise ?? DEFAULT_MRP_PAISE,
      mrpSource,
      schedule: body.schedule,
      rxRequired: body.rxRequired,
      manufacturer: body.manufacturer,
      marketer: body.marketer,
      images: resolved.images,
      cutout: resolved.cutout,
      imageSource: body.imageSource,
      active: false,
      sortOrder,
      internalNotes: null,
      createdAt: i.now,
      updatedAt: i.now,
    });
  let doc!: Product;
  try {
    await withTransaction(async (session) => {
      // Read inside the transaction, so the order is the highest the snapshot holds plus one.
      // Two creates at once can still tie; no index needs sortOrder unique, and a tie only
      // leaves the shelf order between those two to the name.
      const last = await col
        .find({}, { projection: { sortOrder: 1 }, session })
        .sort({ sortOrder: -1 })
        .limit(1)
        .next();
      doc = build((last?.sortOrder ?? 0) + 1);
      await col.insertOne({ ...doc }, { session });
      await appendAudit(
        {
          at: i.now,
          action: "product.create",
          actor: i.staff.actor,
          target: { type: "product", id: doc.slug },
          meta: {
            slug: doc.slug,
            category: doc.category,
            mrpPaise: doc.mrpPaise,
            mrpSource,
          },
        },
        { session },
      );
    });
  } catch (e) {
    if (e instanceof MongoServerError && e.code === 11000)
      return { ok: false, error: "slug_taken" };
    throw e;
  }
  return { ok: true, row: toDetail(doc) };
}

/** Every category, hidden and coming-soon ones included, in shelf order (no internal fields). */
export async function listCategoriesForStaff(): Promise<Category[]> {
  const docs = await (await categories()).find({}).sort({ sortOrder: 1 }).toArray();
  return docs.map(({ slug, name, status, sortOrder }) => ({ slug, name, status, sortOrder }));
}

/** Name and status of a category (its slug, and so its URL, never changes). */
export const CategoryEditBody = z.strictObject({
  name: z.string().trim().min(2).max(40).refine(plain).optional(),
  status: CategoryStatus.optional(),
});
export type CategoryEditBody = z.infer<typeof CategoryEditBody>;

export type UpdateCategoryResult =
  | { ok: true; category: Category }
  | { ok: false; error: "not_found" | "no_change" | "no_active_products" | "claims_not_allowed" };

/**
 * Applies the fields that differ; `category.update` lists their names only. A changed `name` is
 * screened like product copy (`claims_not_allowed`, nothing written): shoppers read it in the
 * category bar and on shelves. Setting a category
 * `live` needs at least one active product in it (checked inside the write's transaction), so a
 * live shelf is never empty: `no_active_products`.
 */
export async function updateCategory(i: {
  slug: CategorySlug;
  body: CategoryEditBody;
  staff: StaffContext;
  now: Date;
}): Promise<UpdateCategoryResult> {
  const col = await categories();
  const current = await col.findOne({ slug: i.slug });
  if (!current) return { ok: false, error: "not_found" };
  const changed = (["name", "status"] as const).filter(
    (k) => i.body[k] !== undefined && i.body[k] !== current[k],
  );
  if (changed.length === 0) return { ok: false, error: "no_change" };
  if (changed.includes("name") && hasBannedClaims([i.body.name])) {
    return { ok: false, error: "claims_not_allowed" };
  }
  const set: Partial<Category> = {};
  for (const k of changed) Object.assign(set, { [k]: i.body[k] });

  const goingLive = set.status === "live";
  let empty = false;
  const written = await withTransaction(async (session) => {
    empty = false;
    if (goingLive) {
      const n = await (
        await products()
      ).countDocuments({ category: current.slug, active: true }, { session, limit: 1 });
      if (n === 0) {
        empty = true;
        return false;
      }
    }
    const res = await col.updateOne(
      { slug: current.slug },
      { $set: set, $inc: { guardRev: 1 } },
      { session },
    );
    if (res.matchedCount === 0) return false;
    await appendAudit(
      {
        at: i.now,
        action: "category.update",
        actor: i.staff.actor,
        target: { type: "category", id: current.slug },
        meta: { slug: current.slug, fields: changed.join(",") },
      },
      { session },
    );
    return true;
  });
  if (!written) return { ok: false, error: empty ? "no_active_products" : "not_found" };
  const { slug, name, status, sortOrder } = { ...current, ...set };
  return { ok: true, category: { slug, name, status, sortOrder } };
}
