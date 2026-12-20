# Catalogue data

## Sources of truth

| File | Role | Edited by |
| --- | --- | --- |
| `data/products.json` | the seed source: the 51 products of the owner's list (2026-12-17), all listed, plus Bemptor-180 (inactive) | hand, through a PR (see the runbooks) |
| `data/product-images.json` | manifest of served images | `pnpm images:sync` only |
| `public/products/<slug>/` | served, content-hashed images | `pnpm images:sync` only |
| `assets/products/original/` | source photos (WebP) | hand |
| `assets/products/cutout/<slug>.webp` | transparent cutout of each hero photo | `scripts/make_cutouts.py` or hand |
| `public/catalogue/placeholder/` | the same placeholder pack and cutout, committed once under their content-hash names for a product created in the staff admin with no photo (`src/server/catalogue/placeholder.ts`); `images:sync` never reads or deletes it (it only owns `public/products/`) | by hand, only if the placeholder pack changes (then new hashed names and the constants in `placeholder.ts`) |
| `assets/products/placeholder/` | the one shared placeholder pack (`pack.webp`, 1500 × 1500) and its cutout, for products whose photo has not arrived | `pnpm images:placeholder` (`scripts/make-placeholder-pack.ts`) only |
| `design/prototype/assets/banners/` | banner composites with `.json` sidecars | `scripts/composite_store_banners.py` |
| `public/banners/`, `public/foil/` | served banner (1792 and phone `-m` crops, not the 1280) and foil rasters; their sidecars are in `assets/{banners,foil}/provenance/`, not served | copied unchanged from `design/prototype/assets/`; `scripts/public-provenance.test.ts` pins them |
| `src/server/catalogue/categories.ts` | the 8 categories (`CATEGORY_LIST`) | code change |
| `data/source/` | the Drive-folder analysis (file list, OCR, mapping) | not edited |
| `docs/catalogue.md`, `docs/missing-products.md` | the owner's 51-product list (the catalogue source since 2026-12-17) and the 21 products on the placeholder | hand |

Do **not** re-run `scripts/build_stage0_docs.py`. It was the Stage 0 generator and rewrites
`data/products.json`, `docs/catalogue.md` and `docs/missing-products.md` from its own hard-coded
table, discarding later edits.

## `products.json`

Top level (zod `CatalogueJson`, strict): `_comment` (optional), `defaultMrpPaise` (must be
`40400`), `products[]` (slugs unique). Each product (zod `ProductJson`, strict, exactly 20 keys):

| Field | Type | Rule |
| --- | --- | --- |
| `slug` | string | lowercase words joined by hyphens, ≤ 64 chars; the URL `/product/<slug>`; unique |
| `name` | string | display name, e.g. "Sacuwin 50" |
| `familySlug` | slug | groups strengths of one brand (e.g. `sacuwin`) for the variant switcher |
| `variantLabel` | string \| null | strength label (`"50"`, `"R40"`, `"50/500"`, `"0.5"`); variants sort by each number of it in turn (50/500 before 50/1000) |
| `category` | category slug | one of the 8 in `CATEGORY_SLUGS` |
| `composition` | `[{ ingredient, strength }]` | at least one; searched by ingredient |
| `dosageForm` | string | e.g. "Film-coated tablet" |
| `packLabel` | string | e.g. "Strip of 14 tablets", "10 ml" |
| `mrpPaise` | int ≥ 2100 \| null | MRP in paise, from the pack's back panel or the owner's price list; `null` when unknown |
| `mrpSource` | `"pack-back-panel"` \| `"price-list"` \| `"default"` | where the MRP came from: the pack, or the owner's product list (xlsx, 2026-12-17); `"default"` exactly when `mrpPaise` is `null` |
| `schedule` | `"H"` \| `"H1"` \| `"G"` \| `"OTC"` | `H` and `H1` require `rxRequired: true` |
| `rxRequired` | boolean | every current product is `true` |
| `manufacturer` | string \| null | `null` when unreadable (explain in `notes`) |
| `marketer` | string | |
| `images` | string[] | repo-relative WebP paths under `assets/products/original/`, in display order; `["assets/products/placeholder/pack.webp"]` for a product on the placeholder |
| `heroImage` | string | one of `images`; it becomes the first image |
| `imageSource` | `"aarvion"` \| `"win2age"` \| `"unbranded"` \| `"placeholder"` | what the photo shows; drives the Win2Age caption and the staff "Needs photo swap" filter (everything but `aarvion`); `placeholder` exactly when the product shows the shared placeholder pack |
| `active` | boolean | inactive products are never public |
| `sortOrder` | int | shelf order within the catalogue |
| `notes` | string \| null | internal; stored as `internalNotes`, never public |

Current products: the per-product list, with MRP, pack and photo, is [docs/catalogue.md](../catalogue.md);
`src/server/catalogue/catalogue-data.test.ts` pins `products.json` to the owner's list (the 51
slugs, every MRP and therapy area, the 21 on the placeholder, Bemptor-180 inactive, every string
through the claims screens). MRPs are per strip or bottle; see [Prices](#prices) for the pack sold and its price.

`sortOrder` within each category: the products listed before 2026-12-17 keep theirs (Sacuwin 0–2
then Bemptor-R40 3 in cardiology, Vildage-M 50/500 20, the eye drops 25–28, Mucohelp 29); those
added from the owner's list follow, **photographed packs before those on the placeholder**
(cardiology 10–14, diabetology 30–55, Hyloage-PG 25, respiratory 30–31, orthopaedics 40–42,
gastroenterology 50–51, urology 60–61). A family ranks by its lowest `sortOrder`, so Vildage-M
50/1000 (placeholder) sits beside 50/500.

Open data questions live in each product's `notes`: the flagged rows of the owner's list
([catalogue.md](../catalogue.md#flagged-rows-the-list-and-the-pack-photo-disagree)), the
manufacturers (the owner's photos show only pack fronts, so `manufacturer` is `null` for every
product added on 2026-12-17), and the Hyloage and Sysnet Ultra manufacturers. Since #51 the
Sacuwin family has the lowest `sortOrder` in Heart care (0–2) so Aarvion-printed packs lead the
first rail (controller ruling in `docs/decisions/rulings.md`); give a new product a `sortOrder`
after its category's existing ones, and never below Sacuwin in cardiology.

## Images

`pnpm images:sync` (`scripts/sync-product-images.ts`):

1. Reads `products.json`; for each product hashes every file in `images` and the cutout
   `assets/products/cutout/<slug>.webp` (SHA-256, first 8 hex characters) and reads its size with
   sharp. A product whose hero is the shared placeholder (`assets/products/placeholder/pack.webp`)
   takes the shared `assets/products/placeholder/cutout.webp` instead.
2. Copies each file **byte for byte** to `public/products/<slug>/<sha8>.webp` (cutouts as
   `cutout-<sha8>.webp`). Sources must already be WebP; nothing is re-encoded.
3. Deletes any file or folder under `public/products/` that the manifest no longer names.
4. Writes `data/product-images.json`: per slug, `photos[]` and `cutout`, each
   `{ src, width, height, from }`, where `from` is the exact repo-relative source string.

**Admin path.** Staff upload photos without a deploy: `POST /api/admin/products/<slug>/photos?kind=photo|cutout` re-encodes the file to WebP and stores it in the file store under `products/<slug>/<sha8>.webp` (`cutout-<sha8>.webp`), served at `/media/products/<slug>/<file>` (`MediaSrc` in `schema.ts`, immutable cache headers). `PUT .../images` then points the product's `images`, `cutout` and `imageSource` at files that exist in the store, with width and height read from the stored file, and writes a `product.photos` audit row. Such a `src` is not under `public/products/` and `pnpm images:sync` neither lists nor deletes it. See [swap-a-product-photo.md](runbooks/swap-a-product-photo.md).

The content hash changes the URL whenever a photo changes, so the CDN can cache images forever
and a Win2Age → Aarvion swap busts every cache. `scripts/sync-product-images.test.ts` (in
`pnpm test:unit`) fails if the manifest drifts from the sources, a target file is missing, or a
product has no cutout. Running `pnpm images:sync` on an unchanged tree changes nothing (verified
2026-12-17: 116 images for 52 products).

**Placeholder pack.** `pnpm images:placeholder` (`scripts/make-placeholder-pack.ts`) draws the
one placeholder: a plain carton with the official Aarvion logo, unaltered, and no product name,
strength, claim or pack text, at 1500 × 1500 on white (the size of the owner's pack photos), plus
its transparent cutout. A product on it (`imageSource: "placeholder"`) still gets its own copy
under `public/products/<slug>/` and its own alt text from the seed; the page shows the name and
strength around it. Swap it for real photos with
[swap-a-product-photo.md](runbooks/swap-a-product-photo.md).

Banner composites (`scripts/composite_store_banners.py`, Python with Pillow) place the cutouts on
the generated scenes in `assets/banners/store/` and write `design/prototype/assets/banners/` with
`.json` provenance sidecars, and the served crops' sidecars to `assets/banners/provenance/` (they name
the Figma file and the generator, so they never go under `public/`). The served copies are `public/banners/<scene>-1792-<hash>.webp` and
`<scene>-m-<hash>.webp` (the hash is of the content, in `HASHES` of `banners.ts`), copied unchanged (the 1280 exports are not served);
`scripts/public-provenance.test.ts` checks the file set, the sidecars, the pixel sizes (1792 × 588,
840 × 472), the generator and a 120 KB cap. Text is never baked into a banner.

## Seed

`pnpm seed` (`scripts/seed.ts`) validates `products.json`, maps each product with
`toProductDoc()` and upserts with `$setOnInsert` keyed on `slug`:

- `notes` becomes `internalNotes`; `heroImage` is dropped after its photo is moved first;
  alt text is generated ("Sacuwin 50 pack, photo 1 of 3");
- `mrpPaise: null` becomes `40400` with `mrpSource: "default"`;
- `createdAt` and `updatedAt` are the run time;
- categories come from `CATEGORY_LIST`.

It is **insert-only**: an existing document (and any admin edit to it) is never changed, and
re-runs report everything as `existing`. A product missing from the manifest exits 1 naming the
slug. Consequence: a change to an existing product or category in the JSON or code does not reach
a database that already has it. Ship such a change with a **catalogue migration**
(`src/server/catalogue/migrations.ts`, run by `pnpm catalogue:migrate`; today
`catalogue-xlsx-2026-12-17`, `catalogue-owner-photos-2026-12-19`, which puts Caftop and
Oloage-KT on the placeholder, and `catalogue-store-facts-2026-12-19`, which adds four manufacturers): per product, a field
group (`active`, `mrp`, `composition`, `manufacturer`, `photos`, `notes`) and the old values the database must
still hold; the new values come from the seed's own document. A document already at the new
values is `done`, one at the old values is updated (`updatedAt` moves on, a `product.update`
audit row from the system actor names the migration), anything else is a `conflict` left for a
person; a category status change likewise (`category.update`), and a category goes live only
with an active product. Photos are a conflict too when the product's name differs from the seed's
(a staff rename rewrote their alt text). Nothing is deleted. `--check` writes nothing. A reviewed
conflict is accepted with `--accept <slug>.<group>` (recorded in `catalogue_migrations` under the
migration's id with the value the database held, and audited as `catalogue.accept` from the
system with `via: "cli"`); later runs report it as `accepted` and exit 0 while the field still holds
that value, and as a `conflict` again once staff change it (D24). The command prints the database
name first and needs `--confirm-production` to write to `aarvion_prod`. Otherwise apply it with a
targeted `updateOne` (the runbooks give each), or
the staff admin API (`PATCH /api/admin/products/<slug>` for copy, price and availability; `PUT /api/admin/products/<slug>/images` for photos). Dropping data and seeding again is only for a fresh or local
database with no admin edits, orders or carts, never Preview or Production.

## Categories

`CATEGORY_SLUGS` (the zod enum in `schema.ts`) and `CATEGORY_LIST` (`categories.ts`) define 8
categories with `status` and `sortOrder`:

| Slug | Name (shopper name, since #51) | Status | `sortOrder` |
| --- | --- | --- | --- |
| `cardiology` | Heart care | live | 1 |
| `diabetology` | Diabetes care | live | 2 |
| `ophthalmology` | Eye care | live | 3 |
| `respiratory` | Respiratory care | live | 4 |
| `gastroenterology` | Digestive care | live (since 2026-12-17) | 5 |
| `orthopaedics` | Bone and joint care | live (since 2026-12-17) | 6 |
| `urology` | Urinary care | live (since 2026-12-17) | 7 |
| `pain-management` | Pain Management | hidden | 8 |

- Only products in **live** categories are public: lists, search, slug lookups and families.
- **coming_soon** categories are listed but show no products.
- **hidden** categories resolve to `null` (their pages 404).
- Slugs never change; display names do. The seed is insert-only, so a database seeded before
  #51 keeps the old names and product order. Reseed it the safe way (README "Reseeding after the
  category rename"): `db.categories.deleteMany({})` then `pnpm seed`, then for products a
  per-slug `db.products.updateOne({ slug: "sacuwin-50" }, { $set: { sortOrder: 0 } })` and the
  same for `sacuwin-100` (1), `sacuwin-200` (2), `bemptor-r40` (3), `bemptor-180` (4). Deleting
  products is only for a fresh or dev database with no admin edits, orders or carts.

## Prices

- `saleUnit({ mrpPaise, packLabel })` in `src/server/catalogue/pricing.ts` is the only price
  function: `{ stripsPerPack, mrpPaise, unitPaise }` for one pack as sold (the MRP of the whole
  pack, and 70% of it rounded down to a whole rupee), throwing `RangeError` for an MRP below 2100 or a non-integer, or for a
  label it cannot read. Constants: `MIN_MRP_PAISE = 2100`, `DEFAULT_MRP_PAISE = 40400`.
- `readPack(packLabel)` reads "Strip of N tablets|capsules" as N and the strips that reach 30
  (ceil(30 / N)); "N ml", "N g" and "Bottle of N tablets|capsules" are singles. `null` is any other label: the
  seed schema rejects it, the admin routes answer 400 `pack_unreadable`, and the public queries leave
  such a product out until staff fix it (the staff table says "Fix the pack").
- A stored cart keeps its quantities and reads them as packs, at today's price.
- An order line freezes the sale unit: `stripsPerPack`, `mrpPaise` (the whole pack's) and
  `unitPaise`. A line from before has no `stripsPerPack`, which reads as 1. Re-order matches a past
  line by its tablets (`reorderQty`), not its pack count.
- The price is never stored. `toPublicProduct()` adds `pricePaise` at read time and strips
  `internalNotes`, `mrpSource`, `createdAt` and `updatedAt`.
- `PERCENT_OFF` (30) is the tag; UI code
  renders prices only through `StampPrice`, `PriceInline` or `Rupees`, and
  `src/lib/price-source.test.ts` forbids `pricePaise`, the old rule or inline discount maths under
  `src/app/**` and `src/components/**`.
- `cartTotals(items)` (`cart-totals.ts`) totals a cart from each line's current MRP: `packs`, `mrpPaise`, `discountPaise` (MRP minus the packs' prices), the rule it was sold under (`discountPercent` 30; an order from before 2026-12-20 has `discountPerPackPaise` 2000 instead, and its receipt still says so), `prepaidDiscountPaise` (only on an order paid online: `prepaidTotals` takes 10% off the cash payable, rounded down to a whole rupee; absent reads as 0), `deliveryPaise` (always 0) and `payablePaise` (the amount charged: the sum of `unitPaise × qty`). A bad MRP or a qty that is not a non-negative integer throws `RangeError`. Cart rules (10 per product, 20 per order) are pure code in `src/server/cart/rules.ts`; a cart stores slugs and quantities only, never a price.
- Orders (O phase) will snapshot prices computed on the server; the browser is never trusted.

## Search

`listProducts({ q })` normalises the query (NFKD, strip marks, lowercase, non-alphanumerics to
spaces), caps it at 64 characters, and keeps products whose name, family slug and ingredients,
joined without spaces, contain every token. No regex is ever built from input. An empty
normalised query returns nothing.
