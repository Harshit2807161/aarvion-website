# Runbook: add a category (or change one)

Categories are fixed in code: the slug is a zod enum (`CATEGORY_SLUGS` in
`src/server/catalogue/schema.ts`) and the list with names, statuses and order is `CATEGORY_LIST`
in `src/server/catalogue/categories.ts`. There are 8 today ([data.md](../data.md#categories)).
Staff can change a category's name and status through the admin API (section B); the slug list stays in code.

Naming rule: shoppers read plain "… care" names (Heart care, Eye care, Digestive care), never
therapy-area words (Cardiology, Ophthalmology) or the word "therapy". Slugs never change once
used, because they are URLs (`/category/<slug>`).

## A. Add a new category

1. Branch: `git fetch origin && git switch -c feat/category-<slug> origin/main`.
2. `src/server/catalogue/schema.ts`: add the slug to `CATEGORY_SLUGS`.
3. `src/server/catalogue/categories.ts`: add
   `{ slug, name, status, sortOrder }`. `status` is `live` (products visible), `coming_soon`
   (listed, no products) or `hidden` (resolves to nothing). Pick a `sortOrder` that places it.
   A `live` category needs an active product (`catalogue-data.test.ts` checks the seed both ways:
   every live category has one, and every category with one is live). On the home page a live
   category beyond the four fixed bento cells gets an extra `tile-more` cell; give it art in
   `BENTO_LAYOUT` (`src/lib/catalogue/home-model.ts`) if it should show a pack.
4. Update the tests:
   - `src/server/catalogue/schema.test.ts` (the `CATEGORY_LIST` expectations);
   - `tests/int/seed.test.ts`: category counts (8 → 9 inserted / existing, and the document
     count);
   - `tests/int/catalogue-queries.test.ts`: `listVisibleCategories()` names and order.
5. Check:

   ```sh
   pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:int && pnpm build
   ```

6. CHANGELOG → Added:
   `- <Name> category (<slug>), <status> (#<pr>).`
7. Existing databases: `pnpm seed` inserts the new category (insert-only) with that scope's
   `MONGODB_URI` and `MONGODB_DB` (not verified here for deployed databases). Cached
   pages show it once the cache expires ("hours") or `revalidateCatalogue()` runs; a direct
   database write does not run it.

## B. Change a name, status or order

The seed inserts any category slug a database lacks, but never changes one it already has. So
editing `CATEGORY_LIST` updates new databases and the tests, while an existing database keeps its
old document until you change it:

- **a targeted update** (not verified here; on Preview or Production only with the owner's OK,
  recorded in `docs/decisions/rulings.md`):
  `db.categories.updateOne({ slug: "<slug>" }, { $set: { status: "live" } })` (or `name`,
  `sortOrder`);
- **all names at once:** the procedure #51 recorded in README ("Reseeding after the category
  rename") and `docs/decisions/rulings.md`: `db.categories.deleteMany({})` then `pnpm seed`,
  which is safe because nothing references a category document, then per-slug `updateOne` of
  product `sortOrder` if the shelf order changed. Never `db.products.deleteMany({})` outside a
  fresh or local database with no admin edits, orders or carts;
- **admin API (use this first):** `PATCH /api/admin/categories/<slug>` as an admin, same-origin,
  body `{ "status": "live" }` and/or `{ "name": "…" }` (name 2 to 40 characters; status `live`,
  `coming_soon` or `hidden`). It writes a `category.update` audit row (field names only) and calls
  `revalidateCatalogue()`. 409 `no_change` when nothing differs. `sortOrder` and the slug are not
  editable there. Product moves between categories go through `PATCH /api/admin/products/<slug>`
  (`category`).

The API refuses 400 `claims_not_allowed` for a name with a banned or therapeutic claim ("cure",
"treatment of", a therapy area) and 400 `no_active_products` to set a category `live` with no
active product. The reverse guard is on the product: `PATCH /api/admin/products/<slug>` answers
409 `last_active_product` when it would deactivate, or move out of its category, the last active
product of a `live` category. Hide the category first (`status: "hidden"`), then change the
product.

To take a `coming_soon` category live it also needs active products with photos
([add-a-product.md](add-a-product.md)). CHANGELOG → Changed:
`- <Name> category is now live (#<pr>).`

## Files touched

`src/server/catalogue/schema.ts`, `src/server/catalogue/categories.ts`, the tests above,
`docs/dev/data.md` (the category table), `CHANGELOG.md`.
