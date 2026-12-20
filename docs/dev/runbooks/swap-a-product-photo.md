# Runbook: swap a product photo (placeholder or Win2Age → Aarvion)

A product may be listed on a **placeholder** photo: the one shared, neutral Aarvion carton
(`imageSource: "placeholder"`, no product text; the page shows the name and strength around it).
Since 2026-12-19, 21 products are listed that way
([missing-products.md](../../missing-products.md)), Oloage-KT and Caftop included (their earlier
Win2Age and unbranded packs came off the site). All of them show in the staff products page under "Needs photo swap"
(`GET /api/admin/products?needsPhotoSwap=1`). Swapping one changes only its photos: it is
already listed, priced and in its category.

## Admin path (preferred)

Needs a signed-in admin (`products.edit`). The uploaded photos are served from the file store
at `/media/products/<slug>/<sha8>.webp`; nothing is committed to git.

1. Photos: JPEG, PNG or WebP, at most 4 MiB and 25 megapixels each (1 to 6 per product, front,
   back and side, square, 1000 × 1000 or larger, white background). The upload re-encodes each to
   WebP q85 (longest side at most 1600 px), applies the EXIF rotation, and drops all metadata.
   The back panel must show the MRP and pack size; if the new pack prints a different MRP, also
   follow [change-an-mrp.md](change-an-mrp.md).
2. For each file: `POST /api/admin/products/<slug>/photos?kind=photo` (or `kind=cutout` for the
   transparent cutout; `kind` is required) with the raw bytes. Answer: `{ image: { src, width, height } }`; the same
   file again answers 200 with the same `src`. This changes nothing on the site yet.
3. `PUT /api/admin/products/<slug>/images` with `{ expectedUpdatedAt, images: [src, …], cutout:
   src | null, imageSource: "aarvion" }` (`expectedUpdatedAt` is the product's `updatedAt` from
   `GET /api/admin/products/<slug>`). The product leaves the "needs photo swap" list, one
   `product.photos` audit row is written, and the catalogue cache expires at once.
4. A refusal is `invalid_image` (a path of another product, or a cutout among the photos),
   `image_missing` (not uploaded), `stale` (reload and retry), or `payload_too_large` (over 4 MiB,
   refused before it is decoded).
5. Uploaded files are never deleted: replacing photos leaves the old files in the store
   (storage only; they are not served unless a product references them, but the URL still works).

The git path below stays for the committed seed (a fresh database, and every product whose photos
are committed).

## Git path (the seed)

30 products show the owner's Aarvion pack photos (2026-12-17). Still to swap: the 21 on the
shared placeholder (`"placeholder"`, listed in [missing-products.md](../../missing-products.md))
and the inactive `bemptor-180` (Win2Age). This runbook replaces any of them with Aarvion photos.

## Before you start

- New photos: front, back and side, square, 1000 × 1000 or larger, white background, **WebP**
  (convert first; the pipeline copies bytes). The back panel must show the MRP and pack size; if
  the new pack prints a different MRP, also follow [change-an-mrp.md](change-an-mrp.md).

## Steps

1. Branch: `git fetch origin && git switch -c feat/<slug>-aarvion-photos origin/main`.
2. Add the photos to `assets/products/original/` as `<slug>--<n>--<description>.webp`. Remove
   the old Win2Age files once nothing in `products.json` references them
   (`grep -n "<old file>" data/products.json`). Never remove or edit
   `assets/products/placeholder/`: the other placeholder products still use it.
3. In `data/products.json` for that product, set `images` (display order), `heroImage` (one of
   them) and `imageSource: "aarvion"`. Clear any `notes` the new photos answer (for a
   placeholder product, the "Placeholder photo: …" note).
4. Make the cutout at `assets/products/cutout/<slug>.webp` from the new hero (a placeholder
   product has none of its own yet: it used the shared placeholder cutout).
   `python3 -I scripts/make_cutouts.py .` rewrites every cutout; restore the others with
   `git checkout -- assets/products/cutout/<other>.webp` (not verified here). Run `git status` and
   confirm only `assets/products/cutout/<slug>.webp` changed, or every product's hash churns.
5. `pnpm images:sync`. The new files get new content-hash names, so every CDN cache misses; the
   old files under `public/products/<slug>/` are deleted.
6. Tests that pin photo details: `scripts/sync-product-images.test.ts` expects 3 photos for
   `sacuwin-50` and 1 for `mucohelp`, and 1500 × 1500 for the first Sacuwin 50 photo;
   `src/server/catalogue/catalogue-data.test.ts` lists which of the owner's rows had a photo
   (`"photo"` / `"no-photo"`) and expects exactly those 21 on the placeholder: flip the row to
   `"photo"` for a product you swap; `tests/int/admin-products.test.ts` counts the
   "Needs photo swap" list (22). Then:

   ```sh
   pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:int && pnpm build
   ```

   The Eye care tile draws `hyloage`, `hyloage-pg` and `sysnet-ultra` upright from `public/tiles/`, made
   by the same script as the banners: run it, then update `TILE_ART` (`src`, size and `from`) in
   `src/lib/catalogue/home-model.ts`. Until then the tile shows the new photo as it is.
7. Banners: if the product is in a banner (the Eye slide shows `hyloage`, `hyloage-pg` and
   `sysnet-ultra`), re-composite with
   `python3 -I scripts/composite_store_banners.py . --review <dir>` (Pillow; the scene PNGs in
   `assets/banners/store/` are gitignored, so copy them from a checkout that has them and check
   their hash against a sidecar's `sceneSha256`; writes `design/prototype/assets/banners/*` and
   their `.json` sidecars, the served crops' sidecars in `assets/banners/provenance/`, and full-size composites into `<dir>` to look at). Keep only the scenes
   you meant to change: `git checkout` the others' files. The script also
   writes the served pair into `public/banners/` under a content hash, `<scene>-1792-<hash>.webp` and
   `<scene>-m-<hash>.webp`, and prints the names: put the hashes in `HASHES`
   (`src/lib/catalogue/banners.ts`). Never reuse a name, or browsers and the image optimiser keep the
   old picture (not the 1280, and never a `.json` sidecar: `public/` is downloadable). `scripts/public-provenance.test.ts` (in
   `pnpm test:unit`) must pass: exact file set, sidecars with `generator`
   `scripts/composite_store_banners.py`, 1792 × 588 and 840 × 472, at most 120 KB each.
8. Update the product's Photos column in `docs/dev/data.md`.
9. CHANGELOG → Changed:
   `- <Name> now shows Aarvion-branded pack photos (imageSource aarvion) (#<pr>).`

## Existing databases

The seed does not update existing products, so the new `images` and `cutout` reach a database
only through:
- **a catalogue migration** shipped with the change (`src/server/catalogue/migrations.ts`, a
  `photos` change matched by the old hero's `src`; run `pnpm catalogue:migrate --check`, then
  `pnpm catalogue:migrate`), as the owner's list of 2026-12-17 did;
- **a targeted update before phase D** (not verified here; on Preview or Production only with
  the owner's OK, recorded in `docs/decisions/rulings.md`): in mongosh,
  `db.products.updateOne({ slug: "<slug>" }, { $set: { images, cutout, imageSource: "aarvion", updatedAt: new Date() } })`.
  Build each `images[]` entry as `{ src, width, height, alt }` from the new
  `data/product-images.json` entry, hero first, and **drop its `from` field** (the public product
  would otherwise expose the repo path). Alt text follows the seed: `"<Name> pack, photo 1 of N"`
  for photos and `"<Name> pack"` for the cutout;
- **phase D admin:** the admin path above (`POST .../photos`, `PUT .../images`); the "needs photo
  swap" filter (`GET /api/admin/products?needsPhotoSwap=1`) lists every product whose
  `imageSource` is not `aarvion`, and `revalidateCatalogue()` runs on save;
- **dropping and reseeding:** only your local docker database (or a fresh one) with no admin
  edits, orders or carts to keep; check `db.getName()` first; **never Preview or Production**.

## What changes on the site

- The product page's Win2Age caption disappears when `imageSource` is no longer `win2age`.
- A placeholder product's page, pocket and bento art switch from the shared carton to its pack.
- The banner rule still holds: banners and category tiles show only `aarvion` packs (DESIGN.md).

## Files touched

`assets/products/original/*`, `assets/products/cutout/<slug>.webp`, `data/products.json`,
`data/product-images.json`, `public/products/<slug>/*`, possibly
`scripts/sync-product-images.test.ts`, `design/prototype/assets/banners/*` and
`public/banners/*`, `docs/dev/data.md`, `CHANGELOG.md`.
