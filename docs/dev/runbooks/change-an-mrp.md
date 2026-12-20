# Runbook: change an MRP

The selling price is never stored: it is always `saleUnit({ mrpPaise, packLabel })`: the MRP of one
strip or bottle, times the strips in a pack (at least 30 tablets), at 30% off rounded down to a whole
rupee. The pack label sets the strips, so changing it changes the price too. So
changing a price means changing the MRP, and nothing else.

There are two places an MRP lives: the seed source `data/products.json`, and the `products`
documents in each database. Because the seed is insert-only, editing the JSON does not change a
database that already has the product.

## A. Correct the seed data (code PR)

1. Branch: `git switch -c fix/<slug>-mrp origin/main` (after `git fetch origin`).
2. In `data/products.json`, set `mrpPaise` (integer paise, at least 2100) and set
   `mrpSource: "pack-back-panel"` (read off the pack) or `"price-list"` (from the owner's product
   list). If the product had `mrpPaise: null` with `"default"`, change
   both: the schema requires `null` exactly when the source is `"default"`. Update or clear
   `notes` if it held the open question (for example Bemptor-R40's "Confirm.").
3. In `src/server/catalogue/pricing.test.ts`, update the slug's entry in `pins` (strips, pack MRP, price), if it has one.
4. Find every other pin. Tests pin the **price** as well as the MRP (for example
   `tests/int/catalogue-queries.test.ts` pins `sacuwin-100` at `38700`), and UI tests will pin
   rupee strings, so grep all four:
   `grep -rnE "<old mrpPaise>|<old pricePaise>|₹<old mrp>|₹<old price>" src tests scripts e2e`.
5. Update the product's row in the `docs/dev/data.md` price table.
6. Check:

   ```sh
   pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:int && pnpm build
   ```

7. CHANGELOG → Fixed for a correction of a misread MRP, Changed for a new printed MRP:
   `- <Name> MRP corrected to ₹<mrp> (price ₹<price>) (#<pr>).`

The design prototype (`design/prototype/`) reads `products.json` through its own generator; it is
a reference artefact and does not need regenerating for a price change.

## B. Change the MRP in a database

- **A catalogue migration** with the code PR (`src/server/catalogue/migrations.ts`: an `mrp`
  change whose `when` is the old `mrpPaise` and `mrpSource`), run with `pnpm catalogue:migrate`
  (`--check` first). It changes only a database still at the old MRP; an admin's edit is left as
  a conflict.

- **Admin API (use this first):** `PATCH /api/admin/products/<slug>` as a staff user with
  `products.edit` (the admin role), same-origin, body
  `{ "expectedUpdatedAt": "<the product's updatedAt>", "mrpPaise": <paise> }` (get `updatedAt` from
  `GET /api/admin/products/<slug>`). The selling price follows at 30% off the pack, `mrpSource` becomes
  `"admin"`, a `product.update` audit row records the old and new MRP, and the route calls
  `revalidateCatalogue()` so the next page view shows the new price. A change of more than 25 %
  answers 409 `confirm_required`; resend with `"confirmLargeMrpChange": true` once you have checked
  the number. 409 `stale` means someone else edited first: reload and retry. The MRP must be 2100 to
  10,000,000 paise. Placed orders keep the MRP they were placed at. The admin screens that call
  this land later in phase D.
- **Without the admin API: a targeted update** (not verified here). On a shared database (Preview or
  Production) only with the owner's OK, because it bypasses the audit log:

  ```js
  // mongosh, connected to the target database
  db.products.updateOne(
    { slug: "<slug>" },
    { $set: { mrpPaise: <paise>, mrpSource: "admin", updatedAt: new Date() } },
  )
  ```

  Record who changed what and why in `docs/decisions/rulings.md`.
- Dropping the database and seeding again is **only for your local docker database** (or a fresh
  one) with no admin edits, orders or carts to keep, and **never Preview or Production**: check
  `db.getName()` first, then follow [setup.md](../setup.md#first-run).
- Pages are cached and a direct database write is **not** expired: in
  Production the old price can show for up to 1 h, so until phase D, **edit, then redeploy**. Browsers may keep
  a page for 5 minutes; cart and checkout always reprice from Mongo
  ([environments.md](../../decisions/environments.md)).

## Files touched

`data/products.json`, `src/server/catalogue/pricing.test.ts`, any other test the grep in step 4
finds, `docs/dev/data.md`, `CHANGELOG.md`.

## Never

- Never store a price, do discount maths in UI code, or round a price up.
- Never set an MRP below ₹21 (the schema rejects it).
- Never lead a headline or banner with the discount.
