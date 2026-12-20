# AGENTS.md

The operating manual for every coding agent (and human) working in this repo. Read it fully
before you change anything. It links to the detail rather than repeating it.

## What this is

The online store of Aarvion Pharmaceuticals (New Delhi). Customers in India log in with an OTP,
upload a prescription, and buy Aarvion's own prescription medicines at **30% off MRP** with free
delivery; a pharmacist checks every prescription before an order ships. Staff work in an admin
dashboard. Product facts: [PRODUCT.md](PRODUCT.md), [docs/requirements.md](docs/requirements.md).

Where the build stands and what is next: [docs/handoff.md](docs/handoff.md).

## Read first

1. [docs/handoff.md](docs/handoff.md): the living state document: what is merged, what is in
   flight, owner blockers.
2. [docs/dev/README.md](docs/dev/README.md): setup, architecture, testing, CI, data, deploy,
   runbooks.
3. [docs/decisions/rulings.md](docs/decisions/rulings.md): every ruling made for the owner.
4. The active plan under [docs/superpowers/plans/](docs/superpowers/plans/), especially its
   "Global Constraints" section.
5. [DESIGN.md](DESIGN.md) before any UI work.
6. The approved project plan, [docs/plan/project-plan.md](docs/plan/project-plan.md), for the
   phase table and the owner's inputs.

## Stack

| Area              | Choice (version in use)                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------ |
| Runtime           | Node 24 (`.nvmrc`, `engines >=24`), pnpm 12.10.1 (`packageManager`)                                          |
| App               | Next.js 16.4 App Router, React 19.3, TypeScript 6.0 strict (held below 7)                                    |
| Data              | MongoDB 8 (docker `mongo:8` locally), `mongodb` driver 7.9, zod 4.6                                          |
| Images            | sharp 0.35                                                                                                   |
| PDF check         | pdf-lib 1.17 (server only, in a worker thread; `src/server/prescriptions/pdf-worker.mjs`)                    |
| Styling           | Tailwind CSS 4.3 (`@tailwindcss/postcss`); design tokens in `src/app/globals.css` `@theme`                   |
| Tests             | Vitest 5.1 (`unit`, `ui`, `int`), Testing Library 16, mongodb-memory-server 11.3, Playwright 1.65 (Chromium) |
| Fonts             | self-hosted subsets through `next/font/local` (`src/fonts/`); never Google Fonts                             |
| Lint and format   | ESLint 9 (`eslint-config-next`), Prettier 3                                                                  |
| Hosting (planned) | Vercel + MongoDB Atlas (Mumbai); see [docs/dev/deploy.md](docs/dev/deploy.md)                                |

Why each was chosen: [docs/decisions/stack.md](docs/decisions/stack.md).

## Repo map

```
src/app/            Next.js routes: api/{health,products,auth/**,cart/**,prescriptions/**,account/{addresses{,/[id]{,/default}},profile,consents/marketing,channels/{send,verify},privacy/{export,delete-request}},enquiries/bulk}, dev/{outbox,styleguide,catalogue/revalidate}, layout, error and global-error, not-found, sitemap.ts and robots.ts, (store)/ route group (customer pages and the footer: the home, category/[slug], product/[slug], login, contact, bulk-orders (B1), legal/*, cart, order/[number], account (profile), account/{addresses,orders,prescriptions,privacy}; the staff admin is the separate `(admin)/` group); the home (`page.tsx`) is complete: banner, quick actions, trust strip, shop by category, rails, ordering steps, FAQ and the close;
                    globals.css (Tailwind 4 @theme tokens)
src/styles/         ported prototype CSS, one file per area (31 stylesheets: base.css is one @layer base, the rest are imported by globals.css into layer(components); see docs/dev/architecture.md) and the token and CSS tests; no selector repeats across files (css-hygiene.test.ts)
src/lib/            helpers: cn, format/, cart/ (the cart store: guest lines in sessionStorage, the server cart when signed in, the API client and the quote), catalogue/ (display.ts wording helpers and home-model.ts for the home bento and rails, client-safe; cached.ts reads, server only), next-url.ts, site-url.ts (server only), claims and price-source tests
src/config/         site.ts (legal facts as the owner gave them; the address included; never add a pharmacist or grievance officer) and routes.ts (ROUTES, PENDING_ROUTES, PENDING_ANCHORS)
src/components/     React components (base/, home/, film/, overlay/, form/, feedback/, shell/, legal/, cart/, catalogue/, product/, search/, auth/, rx/, checkout/, orders/, enquiry/)
src/components/ui/  shadcn primitives (generated, then edited; `// @generated shadcn` on line 1); see docs/dev/architecture.md
src/components/overlay/  dialog and side sheet: `Overlay` (dialog and side sheet), the drag thresholds and `useDragDismiss`
src/fonts/          committed font subsets (Host Grotesk, Geist, Geist Mono) for next/font/local
src/server/         framework-free business logic (the only place rules live)
  catalogue/        schema, pricing, categories, seed, search, queries, order (pure)
  cart/             rules (pure, client-safe), carts (compare-and-set store), service (priced cart), http (what the cart routes share)
  auth/             identifier, otp, users, sessions, cookie, login, guards, roles
  security/         rate-limit, client-ip, origin
  orders/           status (state machine), rules (client-safe), order-number
  account/          addresses (the address book), india (states), profile (name and marketing consent), respond (withAccountUser, the account route frame), channels (adding or changing a phone or email with a code)
  enquiries/        rules (the bulk-order enquiry schema and limits), enquiries (the collection; store and queue the inbox email)
  payments/         paid (the one "this payment pays the order" rule)
  prescriptions/    validity (IST, 6 months), review (transitions, list view), file-check, pdf-scan and pdf-worker.mjs (the PDF parse), prescriptions (records and staging slots), upload (start and finish)
  providers/        mock SMS/email, the MSG91 and Resend adapters (provider-error), fake payments, Razorpay, file-store (lazy: memory-files, local-files, blob-files) and file-keys, the production guard
  db/               client, index registry, register-all
  backup/           the hourly encrypted backup: archive (AES-256-GCM, EJSON), backup (export, prune, verify, restore), store (private Blob `backups/db/`)
  env.ts deps.ts http.ts audit.ts dev-only.ts
tests/int/          integration tests (in-memory Mongo replica set); tests/helpers/ shared helpers
e2e/                Playwright specs (production build)
scripts/            pr-size, merge-gate.sh, sync-product-images, seed, db-indexes (+ Python asset tools)
data/               products.json (seed source), product-images.json (generated), source/
public/products/    generated, content-hashed product images (never edit by hand)
public/foil/, public/banners/  rasters copied unchanged from design/prototype/assets/ (banner and tile names
                    end in a content hash, so a cache never serves a replaced one); their .json
                    provenance sidecars are in assets/{foil,banners}/provenance/, never in public/
                    (pinned by scripts/public-provenance.test.ts)
assets/             source photos, cutouts, brand/official/ (logo masters), banner scenes, fonts/
design/prototype/   approved hi-fi prototype (reference, not app code)
docs/               requirements, catalogue, decisions/, superpowers/plans/, dev/, handoff.md
```

Details: [docs/dev/architecture.md](docs/dev/architecture.md).

## Commands

| Command                                                                                                       | Does                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Needs                                       |
| ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| `pnpm install`                                                                                                | install dependencies                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Node 24, pnpm 12                            |
| `pnpm dev`                                                                                                    | dev server on :3000                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `.env.local`                                |
| `pnpm build` / `pnpm start`                                                                                   | production build and server                                                                                                                                                                                                                                                                                                                                                                                                                                                     |                                             |
| `pnpm lint` / `pnpm typecheck`                                                                                | ESLint / `tsc --noEmit`                                                                                                                                                                                                                                                                                                                                                                                                                                                         |                                             |
| `pnpm format`                                                                                                 | Prettier, writes files                                                                                                                                                                                                                                                                                                                                                                                                                                                          |                                             |
| `pnpm test:unit`                                                                                              | Vitest `unit` + `ui` projects                                                                                                                                                                                                                                                                                                                                                                                                                                                   |                                             |
| `pnpm test:int`                                                                                               | Vitest `int` project                                                                                                                                                                                                                                                                                                                                                                                                                                                            | downloads mongod once                       |
| `pnpm test:e2e`                                                                                               | Playwright against `pnpm build && pnpm start` on :3100                                                                                                                                                                                                                                                                                                                                                                                                                          | Mongo (`pnpm db:up`)                        |
| `pnpm db:up` / `pnpm db:down`                                                                                 | start / stop the local replica set                                                                                                                                                                                                                                                                                                                                                                                                                                              | Docker (colima on macOS)                    |
| `pnpm db:indexes`                                                                                             | create missing indexes; `--check` writes nothing and exits 1 on drift from the registry                                                                                                                                                                                                                                                                                                                                                                                         | `MONGODB_URI`                               |
| `pnpm seed`                                                                                                   | insert-only catalogue seed                                                                                                                                                                                                                                                                                                                                                                                                                                                      | `MONGODB_URI`                               |
| `pnpm catalogue:migrate`                                                                                      | bring an existing database's catalogue up to the committed data: the seed's inserts, then each catalogue migration (compare-and-set, never deletes); prints the database name first; `--check` writes nothing and exits 1 if anything is pending or in conflict; `--accept <slug>.<group>` records a reviewed conflict; production writes need `--confirm-production`                                                                                                           | `MONGODB_URI`                               |
| `pnpm -s staff <grant\|suspend\|reinstate\|profile\|list> …`                                                  | the only way to change staff roles, status and profiles ([runbook](docs/dev/runbooks/manage-staff.md)); never edit `users.role` by hand; production writes need `--confirm-production`                                                                                                                                                                                                                                                                                          | `MONGODB_URI`, `MONGODB_DB`                 |
| `pnpm -s privacy <list\|erase\|refuse> …`                                                                     | the only way an account is erased: `list` shows open deletion requests, `erase --request <id> --confirm <userId>` runs the erase, `refuse --request <id> --reason legal_hold\|other` declines ([runbook](docs/dev/runbooks/handle-a-privacy-request.md)); production writes need `--confirm-production`, and a production erase refuses (`file_store_required`) without `FILE_STORE=blob` and its token, or `file_store_unavailable` when the providers or store cannot be used | `MONGODB_URI`, `MONGODB_DB`                 |
| `pnpm -s backup <list\|verify\|restore> …`                                                                    | the hourly encrypted database archives: `list`, `verify --at <latest\|time>`, `restore --at <time> --to <database>` (refuses a non-empty database without `--replace`, `aarvion_prod` without `--confirm-production`) ([runbook](docs/dev/runbooks/restore-from-backup.md))                                                                                                                                                                                                     | `BACKUP_KEY`, `BACKUP_BLOB_…` or `--file`   |
| `pnpm smoke:prod https://<host>`                                                                              | read-only production smoke: health, pages, headers per route class, sitemap hosts, product metadata, 401s; exit 1 on failure ([runbook](docs/dev/runbooks/deploy-to-production.md))                                                                                                                                                                                                                                                                                             | a deployed URL (or `http://localhost:3100`) |
| `pnpm images:sync`                                                                                            | rebuild `public/products/` and `data/product-images.json`                                                                                                                                                                                                                                                                                                                                                                                                                       |                                             |
| `pnpm fonts:subset`                                                                                           | rebuild the `src/fonts/*.woff2` subsets from `assets/fonts/`                                                                                                                                                                                                                                                                                                                                                                                                                    |                                             |
| `node scripts/shoot.mjs <url> <out> [widths] [--viewport-only] [--motion] [--click <selector>] [--wait <ms>]` | screenshots for the UI plan's visual checks (`--click` clicks the first match then waits 400 ms, e.g. a banner dot; `--wait` waits after load)                                                                                                                                                                                                                                                                                                                                  | Playwright Chromium                         |
| `pnpm pr-size origin/main`                                                                                    | count changed lines against the 1000 cap                                                                                                                                                                                                                                                                                                                                                                                                                                        |                                             |
| `pnpm check:rx-trace`                                                                                         | after `pnpm build`: all five rx routes' traces ship pdf-lib, sharp and the PDF worker (CI `build` job)                                                                                                                                                                                                                                                                                                                                                                          |                                             |

The full local check before every push:

```sh
pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:int && pnpm build
pnpm db:up && MONGODB_DB=aarvion_e2e pnpm db:indexes && pnpm test:e2e   # routes, auth, pages, e2e
```

## Tests

| Project                        | Files                                      | Run it when                  |
| ------------------------------ | ------------------------------------------ | ---------------------------- |
| `unit` (Node)                  | `src/**/*.test.ts`, `scripts/**/*.test.ts` | every change                 |
| `ui` (happy-dom, React)        | `src/**/*.test.tsx`                        | every component change       |
| `int` (Node + in-memory Mongo) | `tests/int/**/*.test.ts`                   | any DB, route or auth change |
| e2e (Playwright)               | `e2e/*.spec.ts`                            | routes, auth, pages, budgets |

Every test file must belong to exactly one project (`scripts/vitest-projects.test.ts` fails
otherwise). How to write each kind: [docs/dev/testing.md](docs/dev/testing.md).

## CI and the merge gate

- `ci.yml`: `lint`, `typecheck`, `unit`, `int`, `build`, `e2e`. `pr-guards.yml`: `pr-title`,
  `branch-name`, `pr-size`.
- **Merge gate:** all nine checks, `lint`, `typecheck`, `unit`, `int`, `build`, `e2e`,
  `pr-title`, `branch-name` and `pr-size`, must each show `pass` by name in `gh pr checks <n>`.
  A missing or pending check blocks. Every PR, docs included, stays at or under 1000 changed lines
  (owner, 2026-12-14; was 800). `scripts/merge-gate.sh <n>` checks all nine and squash-merges;
  `ALLOW_OVERSIZE=1` is allowed only with a ruling recorded in `docs/decisions/rulings.md`.
  GitHub branch protection on `main` requires the same nine checks and linear history, and
  blocks force pushes and deletion (repo public since 2026-11-19). A tenth check, `e2e-browsers`
  (Firefox and WebKit), also runs on every PR; GitHub does not require it, so confirm it passes too. Details: [docs/dev/ci.md](docs/dev/ci.md).

## Branches, commits and PRs

- Branch from up-to-date `origin/main` as `type/short-desc` (lowercase, digits, hyphens;
  types `feat|fix|chore|ci|test|docs|refactor|perf|build`). Never commit to `main`.
- Conventional Commits: `type(scope): imperative summary` (≤ 72 chars), a blank line, then a
  body that explains why. Small atomic commits; keep refactors, formatting and behaviour changes
  apart.
- **No `Co-Authored-By` trailer and no "Generated with" line**, in commits or PR bodies.
- Keep each PR at or under 1000 changed lines (`pnpm pr-size origin/main`), docs included. Over
  the cap, split along commit or file seams into PRs on fresh branches cut from `origin/main`.
  Never drop tests to fit, and never change the guard to pass.
- PR title = a Conventional Commit; body sections What / Why / How tested (with command output)
  / Risks and rollback ([template](.github/pull_request_template.md)).
- PRs are **squash-merged** with `gh pr merge <n> --squash`, without `--delete-branch`.
- **Never force-push, never rewrite pushed history** (`rebase`, `reset --hard`, amending pushed
  commits), never delete remote branches or tags. To bring in `main`, merge it (a merge commit).
- **Ask a human before merging to `main`** unless the owner has authorised you for this work.
  The owner authorised the build controller to merge PRs whose checks are green
  ([project plan](docs/plan/project-plan.md), Context, point 3); implementers never merge their
  own PRs.
- Never change git config, remotes, hooks, repo settings, collaborators, secrets or branch
  protection without asking.

## Business invariants (never break these)

**Prices**

- Selling price = 30% off MRP, rounded down to a whole rupee on the whole pack (never more than 70%
  of its MRP), in integer paise, computed only by `saleUnit({ mrpPaise, packLabel })` in
  [src/server/catalogue/pricing.ts](src/server/catalogue/pricing.ts). It is derived at read time and
  never stored (an order line freezes it). MRP must be at least ₹21 (2100 paise).
- **Minimum 30 tablets:** "Strip of N tablets|capsules" sells as a pack of ceil(30 / N) strips (15 → 2,
  10 → 3, 7 → 5); bottles and anything else sell singly. A cart quantity counts packs, so 1 is
  already the minimum; the limits (10 of a medicine, 20 an order) count packs too.
- A product's `mrpPaise` and `packLabel` are per strip or bottle. What a customer buys is the sale
  unit (a pack): `saleUnit` gives its strips, MRP and price, and every price, MRP, line and total goes through
  it. `readPack` accepts "Strip of N tablets|capsules" and the known singles ("N ml", "N g", "Bottle of N
  tablets|capsules"); any other label is refused and kept off the store. A label edit that changes the
  strips or their tablets asks first, like a large MRP change.
  Staff see strips to pack (`pickText`), never only the number of packs. A line stored without
  `stripsPerPack` is one strip.
- A pack whose MRP is unknown gets ₹404 (`DEFAULT_MRP_PAISE = 40400`), with
  `mrpSource: "default"`.
- A struck MRP and the price beside it are always for the same pack. The tag is `PERCENT_OFF`; never
  inline the maths in UI code. No headline, banner, section or meta title leads with the discount.
- An order keeps what it was sold at: never reprice a stored line or total. `totals.payablePaise` is
  what the customer is charged (gateway, webhook check, refund, cash); `discountPaise` is the MRP
  discount alone.
- **Paying online takes a further 10% off**, rounded down to a whole rupee: `prepaidTotals`
  ([cart-totals.ts](src/server/catalogue/cart-totals.ts)), computed on the server only, stored at
  placement as `prepaidDiscountPaise` (absent reads as 0). Cash on delivery never gets it, the cash
  limit is judged on the cash amount, and nothing changes an order's method after placement: a flow
  that ever does must recompute the totals. Advertise it only where online payment is on.
- A stored cart holds quantities only, read as packs at today's price.

**Prescriptions** ([validity.ts](src/server/prescriptions/validity.ts))

- An Rx is valid only when approved and `rxDate ≤ t < min(validUntil, rxDate + 6 months)`.
  Months are calendar months on the IST (Asia/Kolkata) wall clock, the end is exclusive, and
  the day clamps to the month end (31 Aug + 6 months = 28 or 29 Feb).
- `confirm`, `pack` and `ship` judge the Rx **currently attached** to the order at the
  transition time (`ctx.at`) only. Order placement judges it at the order's `createdAt` (O
  phase). `ctx.at` is server time.
- A calendar day from a form becomes an instant only through `istMidnight("YYYY-MM-DD")`, and an
  instant becomes a shown day only through `istDay`
  ([validity.ts](src/server/prescriptions/validity.ts)); never `new Date("YYYY-MM-DD")`. A
  pharmacist's valid-until is entered as the last valid day and stored as the next IST midnight.
  Review transitions ([review.ts](src/server/prescriptions/review.ts), `reviewRx`): pending →
  approved or rejected; approved → rejected (a revoke, dates kept); rejected is final.
- A decision moves its linked orders in the same transaction
  ([rx-review.ts](src/server/admin/rx-review.ts), `decideRx`): approve confirms `placed` and
  `on_hold` orders; reject or revoke cancels every order still waiting on the Rx (`pending_payment`,
  `placed`, `on_hold`; reason `prescription_rejected`, owner 2026-12-19) and holds `confirmed` and
  `packed` ones (`rx_revoked`, the 7-day path). `rxRejectEffect` in
  [admin/rules.ts](src/server/admin/rules.ts) is the one table. Refunds run after the commit through
  `executeRefund`; every unpaid order with a gateway order is asked about first
  (`checkBeforeCancel`), never cancelled blind. An order left because of that cannot be paid for
  (`ensureGatewayOrder`), and any later staff or system cancel of it becomes
  `prescription_rejected` (`applyTransition`), so its customer is told. Never write a review without its cascade, and never catch a write conflict in
  it: the driver retries the whole decision. Each review records who decided (`by`, `byName`,
  `byRole`, and `pharmacistRegNo` or null); an approval needs `attested: true`. A pharmacist needs a
  registration number to decide; an admin does not (owner, 2026-12-19) and is never called a
  pharmacist in any text. Never log or audit the patient, the
  doctor or either registration number.

**Order state machine** ([status.ts](src/server/orders/status.ts), pure, no DB, no clock)

- Edges: `pending_payment → placed | cancelled`; `placed → confirmed | on_hold | cancelled`;
  `on_hold → confirmed | cancelled`; `confirmed → packed | on_hold | cancelled`;
  `packed → shipped | on_hold | cancelled`; `shipped → delivered | cancelled`. `delivered` and
  `cancelled` are final. An unknown status fails closed. The two cancels after packing (D24 I2,
  controller default awaiting the owner) are staff only and take one reason each
  (`LATE_CANCEL_REASON`): packed → `out_of_stock`, shipped → `rto` (staff "Returned to sender");
  any other actor or reason, and `rto` before shipping, is `invalid_transition`. A paid order is
  refunded like any cancel; a COD one has nothing to collect (every COD cash queue is `delivered`).
  A delivered order may carry an approved return (`OrderDoc.return`; opened and decided by staff,
  task D9): it is refunded like a cancel (`DUE_REFUND` in [orders.ts](src/server/orders/orders.ts)
  matches `delivered` + `return.status: "approved"`), the status stays `delivered`, and COD
  settles `offline` (nothing moves through the gateway). Widen `DUE_REFUND` only through its
  `$and`: `listDueRefunds` adds its own `$or`.
  Staff open and decide a return through `POST /api/admin/orders/[number]/return` (`returns.act`).
  An approved COD return stays cash due (`COD_CASH_DUE`, the dashboard's `returnsCashDue`, and an
  unfinished order for the account erase) until staff record the cash-back (`settle`).
- `ship` needs an AWB and courier; then the Rx is checked; then payment (precedence
  `awb_required → rx_not_valid → payment_required`). `confirm` and `ship` need COD or a paid
  order (one exception: `confirm` from `on_hold` also accepts `refund_pending`, below); `pack` checks the Rx only. `hold` and `cancel` need a 1–500 character reason.
- Actors, checked after the edge and before the guards (else `forbidden_actor`):
  `payment_captured` is `system` only; `confirm`, `pack`, `ship` and `deliver` are `staff` only;
  `hold` is `staff` or `system`; `cancel` is open to any actor. A payment captured, or a
  placement (COD or prepaid) committed, on an Rx that reads rejected under its lock is cancelled by the store in the
  same transaction (`system`, `prescription_rejected`), so no order goes live on a rejected Rx. The customer may cancel only until packed: that is the
  cancel edges (`CUSTOMER_CANCELLABLE` in [rules.ts](src/server/orders/rules.ts)).
- `OrderForTransition.rx` is `null` when no line needs a prescription; the Rx guard is then
  skipped. `transition` returns `effects`, which the caller applies in the same write as the
  status change (a conditional update on `{ _id, status: from }`):
  `hold` on a `paid` order → `flag_refund` (set `refund_pending`; no money moves yet);
  `cancel` on a `paid` or `refund_pending` order → `refund` (idempotent);
  `confirm` from `on_hold` with `refund_pending` → `unflag_refund` (that confirm passes the
  payment guard; `ship` still needs `cod` or `paid`).
- Order numbers are `AAR-YYMM-NNNNN`: IST month, monthly sequence, at least 5 digits, never
  truncated.

**Notifications** ([rules.ts](src/server/notifications/rules.ts), pure)

- Triggers (`notifyTypeFor`, the only table; `rx_approved` only if the order has an Rx): to `placed` from nothing (COD) or `pending_payment` →
  `order_placed`; to `confirmed` → `rx_approved`; to `on_hold` → `on_hold`; to `shipped`,
  `delivered` → the same name; to `cancelled` from `packed` → `out_of_stock`, from `shipped` →
  `returned_to_sender`, from anything else but `pending_payment` → `cancelled`, and for `prescription_rejected` from any status → `rx_rejected` (the one message of a rejection);
  `payment.status` becoming `refunded` → `refunded` (not a status change). Nothing else notifies.
- A message carries the order number, a status sentence, our order link and, for shipped, the courier
  and AWB (email adds an `https` tracking link). **No Rx content**: no medicine, quantity, amount,
  patient or doctor name, reason code, staff note, address or diagnosis. `NotifyVars` is strict.
- **No phone or email in clear in the outbox or logs.** The destination is read from `users` at send
  time and only if verified; the outbox keeps a masked form (`toMasked`) only.
- Dedupe key `order:<orderIdHex>:<seq>:<channel>` (`seq` = the pushed `statusHistory` index, `placed`
  for a COD order's placement, which has no history entry yet, or `refund`); enqueue as an upsert inside the order's transaction, never `insertOne`.
- **Every order change that notifies enqueues in its own transaction** (`notifications/enqueue.ts`,
  called by `applyTransition`, COD `placeOrder` and the two refund writes that set `refunded`, with
  their `session`): a message exists if and only if the change committed. Never enqueue after a
  commit or outside the transaction.
  A channel is queued only if the account has a verified phone or email at that moment (read in the
  same transaction): no email row for a phone-only customer, no SMS row for an email-only one.
- Retries: the first send, then at most 5 retries after 1, 5, 15, 60 and 240 minutes (6 sends in all);
  `retryAt(retriesMade, now)` takes the retries made before the send that failed (`attempts - 1`
  when `attempts` is counted at claim). Masks (`maskPhone`, `maskEmail` in
  [mask.ts](src/server/security/mask.ts)) are the only form of a phone or email stored.

**OTP and sessions** ([src/server/auth/](src/server/auth/))

- OTP: 6 digits from `randomInt`; only an HMAC-SHA256 with `OTP_PEPPER` is stored; 5-minute
  expiry, 5 attempts, single use, 30 s resend cooldown, all enforced in code (the TTL monitor
  is not a security boundary).
- Send order is fixed: a phone while SMS is off is 403 `phone_codes_off` (before anything else) →
  validate → resend cooldown (spends no budget) → 20/h per IP → 3/10 min
  per identifier → issue → deliver; a failed delivery deletes the challenge. The answer never
  depends on whether an account exists.
- Verify order is fixed: a phone while SMS is off is 403 `phone_codes_off` (before anything else)
  → normalise → 60/h per IP (before any challenge or user read) → peek the
  10-per-24 h failure cap → check the code → only a mismatch on a live challenge counts → only then,
  without `signup`, look up the user (unknown: 409; known: consume the code, where a failure is an
  uncounted 400 `invalid_code`) → a suspended user is 403 `account_suspended` (code used up, no
  session, no audit row) → find or create the user → revoke any presented session → new
  session, then the status read again (suspended since: revoke, 403) → clear the failure counter (a failing reset or audit write is logged by error name, never
  fails the login). Every code-check failure (unknown, expired, consumed, exhausted or mismatched
  code, or a bad identifier) is 400 `invalid_code`. The per-IP limit is 429 `rate_limited` and the
  lockout is 429 `too_many_attempts`, both with `Retry-After`; clients treat 429 as its own state.
- SMS can be off (`SMS_PROVIDER=none`, the launch mode): `smsOffered()`
  ([sms-config.ts](src/server/notifications/sms-config.ts)) is the only place that decides it, and
  pages pass it down as a prop. A phone code is then 403 `phone_codes_off` before any other step, no
  SMS is queued, and no text may promise one: new copy that names SMS or a phone code needs both forms
  (`src/app/sms-off-pages.test.tsx`). A marketing opt-in stores the channels it offered
  (`marketingConsent`); anything that sends news reads `marketingChannelsOf`, never `optedIn` alone.
- Sign-up: the right code for an unknown identifier without `signup` is 409 `signup_required`,
  with no user, session or audit row. That check never consumes the code (a match refunds its
  attempt), so the same code logs in exactly once with `signup`. Junk verifies for an unknown
  identifier must behave exactly like a known one's (same 400, same counter, no 429 oracle), so
  they never reveal whether an account exists: nothing reads `users` before the code matches,
  and identifier lookups stay index-backed (`{ $eq, $type: "string" }` hits the partial unique
  index; a plain equality is a collection scan whose time depends on the account).
- Sign-up consent: `signup` requires Terms and Privacy and 18+; its consents
  (`CONSENT_VERSION` = `POLICY_VERSION`, times, OTP channel) are written on insert only and never
  overwritten by a later login.
- Sign-in channels: a phone or email is added or replaced only with a code sent to it, in the link challenge scope (`link:<userIdHex>:<channel>:<value>`, never a login code); every `otp.ts` call passes its scope explicitly. A change ends the account's other sessions in the same transaction as the write, adding or replacing a channel needs a session under 10 minutes old (403 `reauth_required`), and staff sessions are refused (403 `staff_account`).
  Google ([google.ts](src/server/auth/google.ts)) is tied by `sub` only through `linkGoogleSub`, for
  an address Google proves (`googleProvesEmail`) or our email code proved, and only with
  `email_verified`; a link ends no other session but always emails the account's verified address
  (no personal data). Staff never use Google. A Google session is opened only while the account is
  an active customer still tied to that `sub` (`openLoginSession` re-reads it).
- Client IP comes only from `x-real-ip`; IPv6 is bucketed by /64. Never trust
  `x-forwarded-for`.
- Sessions: a 32-byte random token; only its SHA-256 is stored. Cookie
  `__Host-aarv_sid; Path=/; Secure; HttpOnly; SameSite=Lax`. Customer: 30-day sliding, cookie
  re-issued when the session slides. Staff: no `Max-Age`, 30-minute idle, 12-hour absolute.
- Staff routes call `requireStaff(req, cap)` (`src/server/admin/guard.ts`, the only staff gate):
  a staff-kind session, the role fresh from the DB and the capability (`can`, with the stored staff
  profile). A role change or a suspension revokes every session of that user, and `getAuth`
  treats a suspended user as signed out and deletes their sessions before any slide, so
  reactivation never revives one.
- Every mutation calls `assertSameOrigin(req)` inside `withErrors`; auth responses use
  `jsonResponse` (`no-store`); cookies are read from `req.headers`, never `cookies()`.
- Cache Components is on (#60): every GET handler starts with `await connection()` (then
  `requireDevRoute()` under `src/app/dev/`), and route files never export `dynamic`,
  `revalidate` or `fetchCache` (`src/server/route-config.test.ts`).
- Never log or return an OTP code, a session token, a full phone number or email, or
  prescription content. Logs record error names only. The audit log is append-only through
  `appendAudit()` and holds ids and flags only.

**Privacy: what an erase keeps** (provisional until the owner's lawyer confirms it, gate G9; [erase.ts](src/server/privacy/erase.ts))

- A customer asks with `POST /api/account/privacy/delete-request` (3 a day, one open request per
  user); only the owner erases, after checking the request. Nothing in the web app deletes an
  account.
- An erase deletes the `users` document (identifiers, name, addresses, consents), every session,
  the cart, the user's notifications, their unused upload slots and every prescription **no order
  references**, with its file. It keeps every order (lines, totals, the address snapshot: the sale
  record), the prescriptions an order references (the dispensing record) and the audit rows (ids
  only). `rxReferencedByOrder` ([kept.ts](src/server/privacy/kept.ts)) is the one test of
  "referenced": never copy it. Never keep a record the law does not need, and never delete one it
  does. OTP challenges, OTP rate-limit rows and the dev outbox hold a phone number (the outbox also
  an email) and are left to their TTL (minutes to hours; 24 h for the dev outbox, development and
  Preview only), as is an unfinished Google sign-in (`google_signins`: email, name and Google id,
  no user id, 10 minutes).
- It refuses `open_orders` while any order is not `delivered` or `cancelled` (or still owes a
  refund), and `staff_account` for any non-customer role (demote with `pnpm staff` first).
- Concurrency rule: every order placement writes the user's `carts` document in its transaction
  (COD clears it, prepaid `markCartPlacing` marks it), and the erase writes the same document.
  That shared write is the only thing that stops an order being committed for a user the erase
  is deleting: a placement path that skips it breaks the erase. The same holds for Rx uploads: the
  erase deletes the user's `rx_staging` slots, which an upload finishing in flight takes in its
  own transaction. Delete files after the commit, best effort; N8's sweep removes any left behind.
- The same phone can sign up again afterwards, as a new account.

**Content**

- No invented claims: no ratings, reviews, customer or order counts, "bestseller", "trending",
  delivery-time promises, certifications or "licensed". No therapeutic or cure claims (Drugs and
  Magic Remedies Act). Facts not yet supplied render "To be added" (`Pending` or `Fact` from
  `src/components/legal/legal-page.tsx`). The legal page tests run `findClaims`
  (`src/lib/claims.ts`, re-exported by `tests/helpers/claims.ts`) over their rendered text and expect `[]`; each page or section task
  adds it to its tests as it lands. It also flags copy saying every medicine needs a prescription
  [C25]; pass `{ allRx: true }` only where the page computes that from catalogue data. Staff-entered
  product copy and category names are screened on the server (`claims_not_allowed`, 400) with that list plus
  `THERAPEUTIC_CLAIMS`, after NFKC and zero-width removal; every admin write of staff-edited shopper-visible text must call
  `hasBannedClaims`.
- Shoppers read category names as Heart care, Diabetes care, Eye care, Respiratory care (and
  Digestive care, Bone and joint care, Urinary care), never therapy-area words such as
  Cardiology. `CATEGORY_LIST` holds the shopper names since #51. The seed is insert-only, so an
  existing database keeps old names and product order until it is reseeded the safe way: README
  "Reseeding after the category rename" (`db.categories.deleteMany({})` then `pnpm seed`, then
  per-slug `updateOne` of product `sortOrder`).
- The seed gives Sacuwin 50, 100 and 200 `sortOrder` 0–2, so the Aarvion-printed packs lead
  Heart care (controller ruling, `rulings.md`). Keep new products after them.
- **Only the owner's photos:** the site shows only the owner's own Aarvion pack photos
  (owner, 2026-12-19); a listed product without one shows the shared placeholder pack.
  `imageSource` in `data/products.json` marks each; keep it accurate. Banners and category tiles
  use `aarvion` packs only (`banners.test.ts`, `home-model.test.ts`). The `win2age` and
  `unbranded` values stay for staff (the inactive Bemptor-180 is `win2age`; product pages caption
  a Win2Age photo). Swap a photo with [the runbook](docs/dev/runbooks/swap-a-product-photo.md).

**Environments**

- Mock providers are never allowed in production. `isMockForbidden()`
  ([guard.ts](src/server/providers/guard.ts)) refuses them when `VERCEL_ENV=production`, when a
  production build lacks `ALLOW_MOCKS_IN_PROD_BUILD=1`, or when the database is `aarvion_prod`.
  Set `ALLOW_MOCKS_IN_PROD_BUILD=1` only for the e2e build and the Vercel Preview scope.
  Resend's `resend.dev` test sender counts as a mock. New code that sends an SMS or email calls
  `assertSendable(deps, channel)` ([sendable.ts](src/server/notifications/sendable.ts)) first (the
  notify sender from N6), so a mock forced in with `setDepsForTests` is still refused at send time.
- Production sets `MONGODB_DB=aarvion_prod`. Previews use a separate database.
- The production gate ([production-gate.ts](src/server/production-gate.ts)) refuses a
  `VERCEL_ENV=production` build (`pnpm vercel-build`) and boot (`src/instrumentation.ts`) with an
  unsafe or incomplete config; its key table is in [deploy.md](docs/dev/deploy.md#production-gates).
  A new production-only env rule adds a key there (messages name keys, never values). The gate only
  adds refusals: keep the runtime guards too.
- Customer chrome (skip link, announcement, header, category bar, footer) is `withStoreChrome()` in
  `src/components/shell/store-chrome.tsx`, used by the `(store)` layout and by the root
  `not-found.tsx`, which sits outside the group. A new page that renders outside `(store)` and
  wants the chrome calls it; never copy the chrome. Keep exactly one `<LiveRegion/>` (root layout).
  Error boundaries use `retry()` (Next 16.3+), and log only `error.name` and `error.digest`.
- Security headers come only from `src/config/security-headers.ts` (served by `next.config.ts`
  `headers()`); never set a CSP or framing header elsewhere, except the prescription file routes'
  own. A new third-party host in a CSP, or a new `dangerouslySetInnerHTML`, needs a ruling first
  (`inline-scripts.test.ts` allows three). The one document CSP the table does not serve is
  `/admin/**`: it has a per-request nonce and `'strict-dynamic'`, built by `buildCsp("admin", …)`
  and set by `src/proxy.ts`, so admin pages must render per request (a nonce exists only for a request-time render). A path
  variant the case-sensitive proxy matcher misses (`/ADMIN`) keeps the table's nonce-less fallback.
- The staff admin (`src/app/(admin)/`, `src/components/admin/`) is walled off: nothing else
  imports it (`boundary.test.ts`). Admin client code calls the API with `adminFetch` and never
  polls (a background request would slide the staff session's idle window).
- `/dev/*` answers a real 404 where mocks are forbidden, decided by `src/proxy.ts` before anything
  renders. Every dev-only route under `src/app/dev/` also calls `requireDevRoute()` before any
  work (right after `await connection()` in a GET), outside `withErrors`.

**Code rules that protect the invariants**

- Components (`src/components/**`) and client-safe `src/lib/**` import at runtime from
  `src/server/**` only the pure `catalogue/pricing`, `catalogue/search`, `catalogue/order`,
  `cart/rules`, `orders/rules` and (for admin code) `admin/permissions` and `admin/rules`;
  anything else from there is a statement-level `import type` (`src/components/server-imports.test.ts`).
  `src/lib/catalogue/{cached,errors}.ts` and `src/lib/site-url.ts` are server-only (listed in that test): never import them
  from a `"use client"` module.
- Money is integer paise. Inputs reach Mongo only as zod-parsed primitives; no user input becomes
  a regex or an operator object. Public catalogue data never includes `internalNotes`.
- New code in `src/server/**` never calls `new Date()` or `Date.now()`: take `now: Date`; routes
  read `getDeps().now()` once per request.
- Writes that can race are single-document atomic operations (`$inc`, conditional updates,
  upserts with one E11000 retry). Never read-then-write.
- Server code logs only through `log` (`src/server/log.ts`): an event is a string literal and
  fields are ids, codes, numbers, booleans or error names. `src/server/log-guard.test.ts` fails on
  any use of `console` anywhere else under `src/` (client modules aside), with no exemption list.
  Ops strings go under neutral keys: a key with a personal word (`fileName`, `jobName`,
  `storageKey`, `messageId`) redacts a code-shaped value, so prefer `step`, `label`, `prefix`.
- Never throw on missing env at import time; `getEnv()` is the only env authority (`getSiteEnv()` in `src/server/env.ts` is its narrow sibling for `APP_URL` and `VERCEL_ENV`, used by the SEO routes; the root layout's raw `APP_URL` read is the one documented exception).
- Every index has an explicit `name`; to change one, rename it, never change it in place
  ([docs/decisions/db.md](docs/decisions/db.md)); every module that calls `registerIndexes` is
  imported by `src/server/db/register-all.ts`. Every collection needs an entry in `PERSONAL_DATA`
  (`src/server/privacy/inventory.ts`: personal or not, and its retention); `inventory.test.ts` fails
  without one, and a new TTL needs a new index name.

## Secrets

- Never commit secrets. `.env*` is gitignored except `.env.example`, which holds names and safe
  local defaults only. Local values live in `.env.local`; deployed values live in the Vercel
  project's environment variables, per scope.
- Generate `OTP_PEPPER` with `openssl rand -hex 32`. The e2e run uses a random one.
- If you see a key, token, password or connection string with credentials in the working tree, a
  diff, a log or a PR, stop and flag it. Rotation: [runbook](docs/dev/runbooks/rotate-a-secret.md).

## Design truth

- [DESIGN.md](DESIGN.md) and `.impeccable/design.json`: tokens, type, components, Do's and
  Don'ts. They win over any other description of the look.
- Tokens: `src/app/globals.css` carries `design/prototype/css/tokens.css` verbatim in `@theme`
  (fonts excepted); `src/styles/tokens.test.ts` keeps it in step with the prototype and
  DESIGN.md. It is Prettier-ignored so values stay byte-identical: never reformat it.
- [design/prototype/](design/prototype/): the approved hi-fi prototype (store v2, approved by the
  owner on 2026-11-18). The app ports its CSS class names; diff against it.
- Logo: the official logo is served from `public/brand/` (usage guide in its README), with
  masters in `assets/brand/official/` and app icons in `src/app/`, all generated by
  `scripts/trace_logo.py`, never hand-edited. Logo colours are brand-only, never UI colours. Do
  not edit `public/brand/` or `design/prototype/assets/brand/` unless your task says so.
- UI tasks follow the visual check and finish-review gates in the UI plan.
- Spoken feedback goes through the one polite live region: call `announce()` from
  `src/components/feedback/live-region.tsx`; never add another `aria-live="polite"` element.
  The one exception is the banner carousel's track (DESIGN.md: `off` while rotating, `polite`
  otherwise, from `liveMode()`).
  Customer toasts are `toast()` from `feedback/toast.tsx` (one at a time); Sonner and
  lucide-react are banned. shadcn CLI output (`src/components/ui/`) is committed with a first-line
  `// @generated shadcn` marker and must not bring `lucide-react` or `tw-animate-css` with it.

## Decisions

- Rulings made for the owner: [docs/decisions/rulings.md](docs/decisions/rulings.md). Topic
  records: `stack.md`, `db.md`, `environments.md`, `repo.md`. Phase ledgers:
  `phase-f-ledger.md`, `phase-ca-ledger.md`, `phase-ui-ledger.md`. At the end of each phase its execution ledger is
  persisted to `docs/decisions/` the same way.
- To record a decision, add one bullet to the right section of `rulings.md`: **the ruling (date)**,
  the reason, and "Cost if wrong: …". If it replaces an older ruling, say "supersedes …" and edit
  the old line to point at the new one. Never delete history.
- Do not reverse a ruling silently. If a task conflicts with one, stop and ask.

## Definition of done

A change is done only when all of these hold:

1. Tests added or updated, written first where practical, and the full local check passes.
2. A line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md), ending with the PR number.
   When merging `origin/main` conflicts on CHANGELOG.md, keep every line from both sides once,
   under the right heading; never re-add an older wording of a line that main has changed.
3. The matching page under [docs/dev/](docs/dev/README.md) is updated for any new or changed
   command, script, env var, route, data rule, folder, convention or procedure; AGENTS.md too if
   it changes how agents work; a ruling recorded if a rule changed.
   In docs/dev/architecture.md, add or edit only the bullet for the file you touched — one file
   per line — so parallel PRs don't conflict.
4. The PR body has What / Why / How tested (command output) / Risks and rollback.
5. `pnpm pr-size origin/main` is at or under 1000, or the PR is split.
6. CI is green by name (the merge gate above), with no secrets in the diff.

## Do not

- Do not store, hard-code or recompute a price outside `saleUnit()`; never write
  discount arithmetic in UI code.
- Do not let mocks, `/dev/*` routes or `ALLOW_MOCKS_IN_PROD_BUILD` reach production.
- Do not log codes, tokens, phone numbers, emails or prescription content, and do not call
  `console` in server code: use `log`, which redacts by shape. Never add a `no-console`
  exemption to `eslint.config.mjs` or an `eslint-disable no-console`.
- Do not invent ratings, reviews, counts, badges, certifications or medical claims.
- Do not hand-edit `public/products/` or `data/product-images.json`; run `pnpm images:sync`.
  Files in `public/foil/` and `public/banners/` are copied unchanged from
  `design/prototype/assets/`; their sidecars live in `assets/{foil,banners}/provenance/`. Never put a
  JSON file under `public/`: it is downloadable (`scripts/public-provenance.test.ts` pins both).
- Do not re-run `scripts/build_stage0_docs.py`: it overwrites `data/products.json` and the
  catalogue docs.
- Do not change an existing index in place, or add a collection index without a name.
- Do not trust `x-forwarded-for`, and do not call `cookies()` in route handlers.
- Do not add animation, carousel or toast libraries (framer-motion, swiper, gsap, sonner and the
  rest; `scripts/deps-policy.test.ts` enforces it); motion uses `transform` and `opacity` only.
- Do not force-push, rewrite pushed history, delete branches, or merge without the gate.
- Do not add `Co-Authored-By` or "Generated with" lines.
- Do not remove `agentRules: false` from `next.config.ts` (`scripts/next-config.test.ts`): without it
  `next dev` inserts a Next agent-rules block into this file. If you ever see one in a diff,
  revert it; this file is the manual.
- Do not skip, weaken or delete a failing test to get green; fix the cause or ask.
