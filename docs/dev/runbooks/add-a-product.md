# Runbook: add a product

Every product in the owner's list (2026-12-17) is already in `data/products.json` and listed;
19 of them show the shared placeholder pack until their photo arrives
([docs/missing-products.md](../../missing-products.md)): for those, **swap the photo**
([swap-a-product-photo.md](swap-a-product-photo.md)), do not add them again. This runbook is for
a product that is not in the catalogue at all.

## Admin path (preferred)

In the staff admin, **Products > Add product** does steps 1 and 2 in one panel (a product with no photo yet takes the shared placeholder pack); switch it on from the table (step 4).

Needs a signed-in admin (`products.edit`); no code change, branch or deploy. The product is
created **inactive**, so nothing is public until you switch it on.

1. Pick the slug (lowercase, digits, hyphens; e.g. `vildage-m-50-1000`) and upload each photo:
   `POST /api/admin/products/<slug>/photos?kind=photo` (and `kind=cutout` for the transparent
   cutout) with the raw JPEG, PNG or WebP (at most 4 MiB, 25 MP). Each answer is
   `{ image: { src, width, height } }`; see [swap-a-product-photo.md](swap-a-product-photo.md).
   The slug need not exist yet. The back panel must show the MRP and pack size.
2. `POST /api/admin/products` with `{ slug, name, familySlug, variantLabel, category,
   composition, dosageForm, packLabel, mrpPaise, schedule, rxRequired, manufacturer, marketer,
   images: [src, …], cutout, imageSource }`:
   - `mrpPaise` in paise from the back panel (₹21 to ₹1,00,000); `null` when it cannot be read,
     which stores ₹404 with `mrpSource: "default"` (price ₹384). A number stores `mrpSource:
     "admin"`;
   - `schedule` from the pack; Schedule H and H1 need `rxRequired: true` (else 400 `rx_rule`);
   - `familySlug` and `variantLabel` join an existing family (e.g. another strength);
   - `imageSource` honestly (`aarvion`, `win2age`, `unbranded`, `placeholder`);
   - text is checked before anything is stored: a name, label, composition line or maker that
     holds an invisible character (zero-width or soft-hyphen characters, variation selectors,
     Hangul fillers) is a 400 `invalid_request`; one that makes a banned or therapeutic claim
     (cure, "100%", "best price", ratings, "no side effects" and so on) is a 400
     `claims_not_allowed`. The staff path uses the banned list **plus** the therapeutic list
     (the page tests use the banned list only), after the text is normalised (NFKD, combining
     marks and invisible characters removed); the slug and family slug get the therapeutic list
     only, with "-" read as a space (a slug may name a therapy area).
3. Refusals: 400 `claims_not_allowed` (step 2: reword and retry); 409 `slug_taken`; 400
   `image_missing` (a photo is not uploaded) or `invalid_image` (a path of another product, or a
   cutout among the photos); 400 `rx_rule`.
4. Review it with `GET /api/admin/products/<slug>`, then switch it on with `PATCH
   /api/admin/products/<slug>` `{ expectedUpdatedAt, active: true }`. The category must be
   **live** with at least one active product (the category route refuses otherwise); see
   [add-a-category.md](add-a-category.md). The catalogue cache expires at each write. A rename
   (`PATCH` with a new `name`) rewrites the photos' alt text to the new name.
5. The seed never overwrites an admin-created product, and `data/products.json` does not list it.
   If the catalogue is ever rebuilt from scratch, re-create it with these steps (the audit row
   `product.create` records who added it and when).

## Git path (the seed)

Use this to add a product to the committed catalogue (`data/products.json`), for example for a
fresh database.

## Before you start

- Photos: front, back and side of the pack on white, square, 1000 × 1000 or larger, **as WebP**
  (`pnpm images:sync` copies bytes and does not convert). The back panel must show the MRP and
  pack size.
- The product's category must be **live** for it to show; in a `coming_soon` category it stays
  hidden ([data.md](../data.md#categories)). To make a category live, see
  [add-a-category.md](add-a-category.md).
- Confirm the photos print Aarvion's name. A Win2Age-era pack is allowed as a stand-in with
  `imageSource: "win2age"`; another company's brand is never used.
- No photo yet: the product may be listed on the shared placeholder pack. Set `images` and
  `heroImage` to `assets/products/placeholder/pack.webp` and `imageSource: "placeholder"`, and make
  no cutout of your own (the sync gives it the shared placeholder cutout). Say so in `notes`, add
  it to `docs/missing-products.md`, and swap it later with
  [swap-a-product-photo.md](swap-a-product-photo.md).

## Steps

1. Branch: `git fetch origin && git switch -c feat/add-<slug> origin/main`.
2. Copy the photos to `assets/products/original/`, named like the existing ones:
   `<slug>--<n>--<description>.webp`.
3. Add a transparent cutout of the hero photo at `assets/products/cutout/<slug>.webp` (every
   product needs one; the drift test fails without it). `python3 -I scripts/make_cutouts.py .`
   (Pillow) regenerates **every** cutout from each `heroImage`; keep only yours with
   `git checkout -- assets/products/cutout/<other>.webp` for the rest (not verified here). Run
   `git status` and confirm only `assets/products/cutout/<slug>.webp` changed before the next
   step; otherwise every product's hash and URL churns.
4. Add the product to `data/products.json` with all 20 fields ([data.md](../data.md#productsjson)):
   - `mrpPaise` in paise from the back panel with `mrpSource: "pack-back-panel"`, or from the
     owner's price list with `mrpSource: "price-list"`; if the MRP is unknown, `mrpPaise: null`
     and `mrpSource: "default"` (the seed stores ₹404, price ₹384);
   - `schedule` from the pack; `rxRequired: true` for `H` and `H1`;
   - `familySlug` and `variantLabel` to join an existing family (e.g. another Sacuwin strength);
   - `sortOrder` after the category's existing products. In cardiology never go below the Sacuwin
     family (0–2): the Aarvion-printed packs lead Heart care (controller ruling in
     `docs/decisions/rulings.md`);
   - `imageSource` honestly (`aarvion`, `win2age`, `unbranded`);
   - anything unconfirmed goes in `notes` (internal only).
5. `pnpm images:sync`. It adds `public/products/<slug>/` and updates `data/product-images.json`.
6. Update the tests pinned to the catalogue:
   - `src/server/catalogue/pricing.test.ts`: add the slug and its price (MRP − 2000) and the new
     count. It calls `sellingPricePaise(p.mrpPaise)` on the raw JSON, which throws for a `null`
     MRP, so for an unknown-MRP product make the loop use
     `sellingPricePaise(p.mrpPaise ?? DEFAULT_MRP_PAISE)` and expect `38400`;
   - `src/server/catalogue/schema.test.ts` and `src/server/catalogue/seed.test.ts`: the product
     count (`toHaveLength(52)`, "all 52 products");
   - `src/server/catalogue/catalogue-data.test.ts`: it pins the catalogue to the owner's list of
     2026-12-17; add the row (slug, MRP, area, photo or not) when the owner adds the product;
   - `tests/int/seed.test.ts`: the inserted and existing counts and the document count;
   - `tests/int/catalogue-queries.test.ts`: the count, the first and last slugs in order, and
     the family or category lists the product joins.
7. Update `docs/catalogue.md` (add the row to its area's table) and, for a placeholder product,
   `docs/missing-products.md`.
8. Check:

   ```sh
   pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:int && pnpm build
   pnpm pr-size origin/main   # data/** and images are not counted
   ```

9. CHANGELOG, under `[Unreleased]` → Added:
   `- <Name> (<slug>) listed in <category> at MRP ₹<mrp>, price ₹<price> (#<pr>).`
10. Open the PR; merge through the gate ([ci.md](../ci.md#the-merge-gate)).

## Existing databases

The seed is insert-only, so running it adds the new product and changes nothing else:
`pnpm seed` locally, and for a deployed database run it with that scope's `MONGODB_URI` and
`MONGODB_DB` (not verified here). Cached pages show
the product once the cache expires ("hours") or `revalidateCatalogue()` runs; a direct database
write does not run it (the admin writes do).

## Files touched

`assets/products/original/*`, `assets/products/cutout/<slug>.webp`, `data/products.json`,
`data/product-images.json`, `public/products/<slug>/*`, the tests in step 6,
`docs/catalogue.md`, `docs/missing-products.md`, `docs/dev/data.md`, `CHANGELOG.md`.
