# Handoff

The living state document for whoever takes over the Aarvion storefront, agent or human. Read
[AGENTS.md](../AGENTS.md) first, then this page. **Every PR that merges, opens a phase or clears
an owner action updates "Current state" in the same PR**, so this page stays the one place that
says where the build is.

Repo: `Harshit2807161/aarvion-website` (public since 2026-11-19). Owner: Aarvion Pharmaceuticals, New Delhi. The
owner delegated design and build decisions and authorised the build controller to merge green
PRs ([project plan](plan/project-plan.md), Context, point 3); every ruling made for them is in
[decisions/rulings.md](decisions/rulings.md) for review. History by PR: [CHANGELOG.md](../CHANGELOG.md).

## Current state

**As of 2026-12-16, `main` is at `9fb96049` (#451).** The UI phase, Phase K+R and Phase O (orders
and payments) are complete: the O21 finish-review gate landed in #451 (one unpaid order per cart
revision, the order list and focus fixes, reduced-motion hover nudges, the fake gateway's pay
buttons, and the checkout and order-line fixes from the visual pass). Phase N (notifications) is
built and its gate (N12) is applied in `fix/n-finish-review`: a stuck `rx-staging/` error no longer
stops the `rx/` sweep, a message that cannot be rendered is `dead` `permanent` (not
`outcome_unknown`), email links may use every loopback host the vars schema accepts, and expected
skips are logged below error level. The execution ledgers are
[decisions/phase-o-ledger.md](decisions/phase-o-ledger.md) and
[decisions/phase-n-ledger.md](decisions/phase-n-ledger.md). The live smokes of both gates are
blocked on the owner: a Razorpay test-key order, a cancel with refund and the webhook re-sent as
`duplicate` (owner action 6); one real email and one real SMS per template (owner actions 2 and
3). Nothing is deployed.

What a visitor sees on a local build: the store chrome (announcement bar, header with search,
sign-in dialog, cart pill and cart drawer, category bar, footer); a complete home page (hero
banner, quick actions, trust strip, "Shop by category" bento, product rails, How ordering works
with the scroll film, FAQ, the close); category pages (`/category/<slug>`, with coming-soon and
404 cases); product pages (`/product/<slug>`: gallery, buy box, strength switcher, facts,
JSON-LD); header search; the sign-in dialog and `/login` (OTP by email or phone, sign-up with
consent); the policy pages (`/legal/{privacy,terms,returns-cancellation,shipping,
prescription-policy,grievance}`) and `/contact`; `/sitemap.xml` and `/robots.txt`; 404 and error
pages. The cart is a server cart: a guest's lines live in `sessionStorage` and are priced by the
quote route, and on sign-in they merge into the account's cart (the larger quantity per
medicine, at most 10 per medicine and 20 packs per order). `/cart` and the drawer price every
line from Mongo. `/account/prescriptions` lists the shopper's prescriptions with their status and
holds the upload form (a photo or a PDF up to 8 MiB, checked and stored privately); signed out
it asks them to sign in. Checkout links to `/checkout` (built in O: address, prescription, payment, review and place), whose placed orders land on `/order/<number>` (the order page, built in O18), `/account/orders` lists the customer's orders (O19), and `/account` is the profile (P6, P7: the name, and the phone and email, each added or changed with a code after a sign-in from the last 10 minutes), `/account/addresses` is the address book (P8). `/account/privacy` holds the marketing switch, what the customer agreed to, the data download and the deletion request (P9).
No route is pending (`PENDING_ROUTES` is empty): see "Deploy blockers".

Routes on `main`:
- Pages: `/`, `/category/[slug]`, `/product/[slug]`, `/login`, `/contact`, `/legal/*`,
  `/cart`, `/checkout`, `/order/[number]`, `/account` (the profile), `/account/addresses`, `/account/orders`, `/account/prescriptions`, `/account/privacy`, `/sitemap.xml`, `/robots.txt`, and the dev-only `/dev/styleguide`.
- APIs, auth and catalogue: `GET /api/health`, `POST /api/auth/otp/send`,
  `POST /api/auth/otp/verify`, `GET /api/auth/me`, `GET /api/auth/session`,
  `POST /api/auth/logout`, `GET /api/products` (search).
- APIs, cart (signed in, except the quote): `GET /api/cart`, `POST /api/cart/items`,
  `PUT` and `DELETE /api/cart/items/[slug]`, `POST /api/cart/merge`, and the public, no-write
  `POST /api/cart/quote` (60 a minute per IP bucket).
- APIs, prescriptions (signed in): `GET` and `POST /api/prescriptions` (list; finalise an
  upload), `POST /api/prescriptions/staging` (a staging slot), `PUT /api/prescriptions/staging/[id]`
  (the bytes, when `FILE_STORE` is not `blob`), `POST /api/prescriptions/blob-token` (the Blob
  client-upload token), and `GET /api/prescriptions/[id]/file` (owner only, audited `rx.view`).
- APIs, account (signed in, every handler through `withAccountUser`; Phases O, P and H): `GET` and
  `POST /api/account/addresses`, `PUT` and `DELETE /api/account/addresses/[id]`,
  `POST /api/account/addresses/[id]/default`, `GET` and `PATCH /api/account/profile`,
  `PUT /api/account/consents/marketing`, `POST /api/account/channels/send` and `/verify` (a sign-in
  from the last 10 minutes), `GET /api/account/privacy/export` (H8), and `GET` and
  `POST /api/account/privacy/delete-request` (H9).
- Admin pages (staff only; static shells that load their data from `/api/admin/**`, noindex):
  `/admin` (dashboard), `/admin/prescriptions` and `/admin/prescriptions/[id]`, `/admin/orders`
  and `/admin/orders/[number]`, `/admin/queues`, `/admin/products`, `/admin/notifications`,
  `/admin/staff`; any other `/admin/**` path shows the admin 404 with HTTP 200 (ruling). The Rx
  viewer's static frame is `/admin-viewer/pdf.html` (pdf.js copied in at build).
- APIs, admin (every handler `requireStaff` with a capability; mutations check Origin and
  `limitStaff`): `GET /api/admin/me`, `/dashboard`, `/audit`, `/staff`, `/categories`,
  `/notifications`, `/queues/mismatches`; `GET /api/admin/prescriptions`, `GET .../[id]`,
  `GET .../[id]/file` (audited `rx.view`), `POST .../[id]/decision`; `GET /api/admin/orders`,
  `GET .../[number]` (audited `order.view`), `GET .../[number]/notifications`, `POST .../[number]/`
  `actions`, `payment-check`, `refund` and `return`; `GET` and `POST /api/admin/products`,
  `GET` and `PATCH .../[slug]`, `POST .../[slug]/photos`, `PUT .../[slug]/images`;
  `PATCH /api/admin/categories/[slug]`; `POST /api/admin/notifications/[id]/resend`;
  `POST /api/admin/queues/mismatches/resolve`. Product photos are served by
  `GET /media/products/[slug]/[file]`.
- Dev only (a real 404 in production, decided in `src/proxy.ts`): `GET /dev/outbox`,
  `/dev/styleguide`, `/dev/catalogue/revalidate`.

Collections: [architecture.md](dev/architecture.md#collections-and-indexes).

### Merged

| Phase | PRs | What exists |
| --- | --- | --- |
| Stages 0–3: data, requirements, design | #1, #37, #43 | catalogue docs and seed data; requirements v0.1 (owner accepted the defaults); `DESIGN.md`; the hi-fi prototype (store v2 approved by the owner on 2026-11-18) |
| F Foundation | #2–#14 | Next.js app, env loader, health route, CI and PR guards, Mongo client and index registry, provider container with mocks, Playwright harness |
| C Catalogue | #16–#20 | schemas, pricing, hashed images, insert-only seed, queries and search |
| A Auth | #21–#40 | rate limiter, OTP send and verify, sessions, guards, `/api/auth/me`, logout, audit log, preview isolation, `/dev/outbox`, auth e2e |
| O1 order domain | #35, #36, #38, #39 | Rx validity, pure order state machine, order numbers |
| Agent docs and merge gate | #49–#66, #86 | AGENTS.md, CLAUDE.md, `docs/dev/`, CHANGELOG, `scripts/merge-gate.sh`, the project plan |
| **UI phase (complete)** | #45–#192 (44 tasks) | tokens, fonts, icons, base and form components, overlay, toast and live region; cached tagged catalogue reads; shell (header, category bar, footer, 404 and error pages, policies); cart store, controls and pill (session-only); the whole home with the scroll film; category and product pages with SEO; header search; login, sign-up and the sign-in dialog; the official logo. Execution ledger: [decisions/phase-ui-ledger.md](decisions/phase-ui-ledger.md); rulings: [decisions/rulings.md](decisions/rulings.md) ("Phase UI") |
| **K+R: cart and prescriptions (complete)** | K #179–#266, R #180–#268 (K1–K7, R1–R7) | K: pure cart rules and totals, the compare-and-set cart store and priced service, the cart and quote routes, guest merge, the cart store backed by the server cart when signed in (`CartSync`), `/cart` and the cart drawer. R: IST dates, review transitions and the list view; image re-encode and the pdf-lib PDF check; local and private Vercel Blob file stores with a build gate; records, staging slots, the leased and idempotent finalise; the five prescription routes; the upload form and `/account/prescriptions`. Execution ledger: [decisions/phase-kr-ledger.md](decisions/phase-kr-ledger.md); rulings: [decisions/rulings.md](decisions/rulings.md) ("Phase K+R plan" and "Phase K+R execution rulings") |
| O wave 1 (orders and payments) | O1 #264, #269; O2 parts 1–2 #272, #278; O3 #267, #270; O4 #265, #271; O5 #273, #276, #277, #279 | the order rules and actor-checked state machine with the refund deferral; the address book service and routes; the `PaymentGateway` contract, the Mongo-backed fake and the shared contract suite; `withTransaction`, the `orders` collection, its indexes and reads; the `none` gateway and the Razorpay adapter over `fetch`, wired into `getDeps()` |

### In flight

Phase K+R ([plan](superpowers/plans/2026-11-27-phase-kr-cart-prescriptions.md)): every task is
merged. The KR8 finish review (approved with fixes: 0 Critical, 3 Important, 12 Minor) is being
fixed in three PRs: A #274 (the PDF scan's start-up timeout, I1), B #275 (this handoff, the rulings,
the persisted ledger and the owner copy list: I2, I3) and C (the cheap Minors). Minors not fixed
are carried with reasons in `decisions/rulings.md`, "KR8 finish-review carries". The phase closes
when all three merge.

Open PRs on 2026-11-29:
- KR8: #274 (A) and #275 (B); C follows.
- Phase O: #280 (O2 part 3, `applyTransition`). #261 is the original unsplit O1 PR, superseded
  by #264 and #269; it can be closed.

Phase O (orders and payments) is in progress:
[superpowers/plans/2026-11-28-phase-o-orders-payments.md](superpowers/plans/2026-11-28-phase-o-orders-payments.md)
(21 tasks O1–O21; its provisional rulings are in `decisions/rulings.md`, "Phase O plan"). O1 (order
rules), O3 (address book), O4 (gateway contract and fake) and O5 (the `none` gateway and the
Razorpay adapter) are merged; O2 (order store and transactions) is in progress, with parts 1 and
2 merged and `applyTransition` open in #280. O6 (placement)
reads the K+R cart and prescriptions: `readCart`, priced with `getPurchasableBySlugs` and
`cartTotals`, and `listRxForUser` with `rxView` (see the K+R plan, "After this plan").

Phase D (admin) is built:
[superpowers/plans/2026-11-30-phase-d-admin.md](superpowers/plans/2026-11-30-phase-d-admin.md)
(D1–D22, #364 to #507; ledger [decisions/phase-d-ledger.md](decisions/phase-d-ledger.md), rulings in
`decisions/rulings.md`, "Phase D plan", "Phase D preflight rulings" and "Phase D execution
rulings"). Staff sign in through `/login?next=/admin` with a role granted by `pnpm -s staff`
(admin, pharmacist, operations; [runbook](dev/runbooks/manage-staff.md)); the admin has a
dashboard, the Rx queue and review with the sandboxed pdf.js viewer, the orders list and detail
with every staff action, the payment, refund, return, COD and Rx-lapsed queues, products and
therapy areas (MRP, photos, Add product, the server's therapeutic-claims screen), failed
notifications with Resend, the audit trail and the read-only staff list. The D24 finish review
(0 Critical, 4 Important, 14 Minor) passed all six of its checks and is being fixed in five PRs
`fix/d-finish-review-1` to `-5` (this docs PR first; then the session keep-alive, the Rx tabs'
cursor, UI wording and the server minors). The D20 follow-up (#507: create a product with no
photo, a stated MRP) has landed. Still open: D23 invoices (owner action 8), the courier-return and
out-of-stock flow (owner action 41, its own PR after the fix wave), and owner actions 37–42.

Phase H (hardening and production readiness) has a plan, not started:
[superpowers/plans/2026-11-30-phase-h-hardening.md](superpowers/plans/2026-11-30-phase-h-hardening.md)
(17 tasks H1–H17; its provisional rulings are in `decisions/rulings.md`, "Phase H plan"). H4 is still the
production gate and H5 the runbook and smoke script; H17 is the first deploy. Wave 1 (security headers,
the redacting logger, the gates, Sign out, data export, deletion requests, retention, index drift,
the image queue, axe and 360 px) can run beside O, N and D. Lighthouse CI waits for a Vercel Preview
(owner gates G3, G4), budget recovery waits for O, N and D's store changes, and H17 waits for P1 and
the owner gates G1–G13 listed in the plan. H6 is struck (preflight R2): P5 builds the Sign out action under the account rail.

Phase P (customer account) is built:
[superpowers/plans/2026-11-30-phase-p-account.md](superpowers/plans/2026-11-30-phase-p-account.md)
(P1–P11, #366 to #477; ledger [decisions/phase-p-ledger.md](decisions/phase-p-ledger.md), rulings in
`decisions/rulings.md`, "Phase P plan" and "Phase P execution rulings"). The account shell and rail
with Sign out (P5), the profile with its sign-in channels (P6, P7), the address book (P8) and the
privacy section (P9) are live; the P12 finish review's fix wave (#485, #486, #489, #492, #494, #497,
#499 and this docs PR) added the back/forward-cache handling on every private page, the first-load
guard and the shared `useAccountView`. Open for the owner: PG1 (the NEW copy in
`owner/copy-approvals.md`, including the export-timeout wording) and PG2 (the plan's rulings,
including the step-up). Carried: CI `retries: 1` to H16; telling the old identifier about a change
(DLT template) to the owner list.

Phase N (notifications) has a plan, not started yet:
[superpowers/plans/2026-11-28-phase-n-notifications.md](superpowers/plans/2026-11-28-phase-n-notifications.md)
(12 tasks N1–N12; its provisional rulings are in `decisions/rulings.md`, "Phase N plan"). Its wave 1
(N1–N8: rules, templates, MSG91 and Resend adapters, the outbox, the sender and notify cron,
`FileStore.list` and the prescription file sweep) is pure or server-only and can run beside O;
N9–N11 wait for O2, O6, O9, O10, O18 and O20. Real SMS needs DLT (owner action 3: 8 templates, not
6, plus the site URL whitelisted) and real email a verified domain (owner action 2).

The controller keeps a per-phase execution ledger in the gitignored `.superpowers/sdd/<plan>/`
of its build checkout. **At the end of each phase it is persisted to `docs/decisions/`**
(`phase-f-ledger.md`, `phase-ca-ledger.md`, `phase-ui-ledger.md`, `phase-kr-ledger.md`), with local
paths and agent ids redacted (the repo is public), and its rulings are copied
into `docs/decisions/rulings.md`.

### Deploy blockers

Everything here must be true before the first production deploy (the step-by-step is
[dev/runbooks/deploy-to-production.md](dev/runbooks/deploy-to-production.md), with the launch checklist). The H4 production gate (see
[deploy.md](dev/deploy.md#production-gates)) checks as many as can be checked in code, failing
`pnpm vercel-build` and refusing to boot with `VERCEL_ENV=production`.

1. **Set `PAYMENTS_PROVIDER=none` or the Razorpay keys, and SMS and email need DLT and a verified
   domain.** The Razorpay adapter and the reconcile cron are built (O); the fake gateway is
   refused in production. With `none`, prepaid checkout is off and only cash on delivery places
   orders; online payments also need `SITE_CONFIG.onlinePayments` (blocker 7). The MSG91 and
   Resend adapters and the outbox sender are built (N) but need DLT-registered templates and a
   verified sender domain (owner actions 2 and 3); mocks are refused in production, so nobody can
   sign in or be messaged until they exist.
2. **Legal facts are "To be added"** (drug licence numbers, registered pharmacist, grievance
   officer, GSTIN, customer care, data storage and retention, liability and governing law).
   The H4 gate (`pendingLegalFields()`) covers `SITE_CONFIG` only, not page copy (owner actions 7,
   23, 24).
3. **Startup assertions (enforced by the H4 gate):** with `VERCEL_ENV=production` the gate refuses
   a `MONGODB_DB` other than `aarvion_prod` (or a URI path naming another database), and an
   `APP_URL` that is unset, not `https` or a loopback or `.localhost` host, at build and at boot.
4. **No security headers** (`next.config.ts`): no CSP, `frame-ancestors 'none'` (so `/login`
   cannot be framed), `nosniff` or HSTS. Phase H.
5. **The database must be seeded** (`pnpm db:indexes && pnpm seed`) in every Vercel scope before
   a build: every build reads the catalogue (owner action 5).
6. **The account is built.** Sign out is done (P5: the account rail's button, `POST /api/auth/logout`). `/account` (the profile, P6),
   the address book `/account/addresses` (P8) and the privacy section `/account/privacy` (P9: marketing switch, consents view, data download, deletion request) are built; a deletion request waits for the owner's `pnpm privacy`. `PENDING_ROUTES` is empty (`/checkout`, the order page `/order/…`, the order list `/account/orders`, the cart, `/cart`, `/account/prescriptions`, `/account`, `/account/addresses` and `/account/privacy` have
   shipped). Since #173 a real
   sign-in exists and the account rail's Sign out ends it; `RxPage` clears its list when the session ends elsewhere (both P5). The H4 gate enforces this: a production build and boot are refused while
   `PENDING_ROUTES` is non-empty. The Sign out action is P5's (preflight R1 struck H6).
7. **Online payments stay hidden** while `SITE_CONFIG.onlinePayments` is false (no UPI or card
   claims; the ordering steps, FAQ, footer, trust strip and Terms already branch on it). Flip it
   only with live Razorpay keys.
8. **Repo hygiene before launch:** the provenance sidecars in `public/**/*.json` and the
   "Where everything lives" table below name the owner's Figma file key (access still needs
   Figma permission): move or redact; decide log retention for the search `q` parameter (it
   travels in the URL).
9. **Watch after launch:** search, `/api/products`, OTP send and the guest cart quote
   (`/api/cart/quote`, 60 a minute) are rate limited per IPv4 bucket;
   mobile carrier NAT can put many shoppers behind one address, so watch the 429 rate.

10. **K+R deploy prerequisites** (owner actions 25–30 below): the Blob stores, `pnpm db:indexes`
    on every target, the build command, the Preview smoke, the Safari check and the copy
    approval. Finalise also needs a replica set (Atlas has one; a standalone `mongod` fails every
    upload), and Functions memory stays at Standard (2 GB) or above.

UI plan tasks: all 44 are merged; K+R's 14 tasks are merged. The ledgers have the per-task record.

### Open owner actions and blockers

| # | Item | Why it matters | Blocks |
| --- | --- | --- | --- |
| 1 | **Reseed existing databases after #51:** follow README "Reseeding after the category rename" in each database seeded before #51 (local dev, and any preview): `db.categories.deleteMany({})` then `pnpm seed`, then the per-slug `updateOne` of product `sortOrder`. Never `db.products.deleteMany({})` outside a fresh or local database with no admin edits, orders or carts | the seed is insert-only, so old names and Bemptor-first order stay | correct category names and shelf order |
| 2 | A domain, verified in Resend (SPF, DKIM and DMARC), with open and click tracking switched off; then `RESEND_API_KEY` and `EMAIL_FROM` on that domain (not `resend.dev`) | email OTP and the order emails need a verified sender; the emails carry no images and no tracking | email in production (N) |
| 3 | DLT registration with MSG91: the entity, the six-letter header, the **8 templates** (`otp`, `order_placed`, `rx_approved`, `rx_rejected`, `shipped`, `delivered`, `cancelled`, `refunded`) copied word for word from [dev/runbooks/register-sms-templates.md](dev/runbooks/register-sms-templates.md), and the **site URL whitelisted** (the `APP_URL` origin plus `/order/`: every SMS links only to `<APP_URL>/order/<number>`); name each MSG91 template variable exactly as the runbook says; then `MSG91_AUTH_KEY`, `MSG91_SENDER_ID` and the template ids in `MSG91_TEMPLATES` | required by Indian law for any SMS; takes days; a template whose text differs from what is registered is rejected | SMS OTP and order SMS (N) |
| 4 | Vercel Pro team, linked to GitHub | Hobby is non-commercial. Also (Lighthouse CI, `docs/dev/ci.md`): keep Git Fork Protection on and never authorize a fork deployment without reading its `.github/` diff; create a separate bypass secret for Lighthouse (not the one exposed to deployments) as `LHCI_BYPASS_SECRET` in a GitHub Environment named `lighthouse` whose deployment branches are the default branch only (not a repository secret); set the variable `LIGHTHOUSE_PREVIEW_HOST_SUFFIX` (`-<team-slug>.vercel.app`) | previews and deploy |
| 5 | MongoDB Atlas, Mumbai; then seed each Vercel database with `pnpm db:indexes && pnpm seed` (**Preview first**, since the `(store)` layout reads the catalogue for the footer; `aarvion_prod` before the first deploy) | every build reads the catalogue (the footer's categories), so an unseeded scope fails closed | previews and deploy |
| 6 | Razorpay test keys (by the O phase), then KYC and live keys. In the dashboard, turn on **automatic capture**, and add a webhook to `/api/payments/webhook` (events `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed`) with its secret in `RAZORPAY_WEBHOOK_SECRET` ([setup](dev/setup.md)) | online payments | prepaid checkout |
| 7 | Drug licence numbers, registered pharmacist, grievance officer, GSTIN, customer care details | legal display on footer, contact and policies; Razorpay KYC; the H4 gate | launch |
| 8 | Who issues the GST invoice (Aarvion or a dispensing partner), HSN codes and GST rates | invoices | order invoices (O) |
| 9 | Legal confirmation for selling Schedule H medicines online (retail licence or licensed dispensing partner, registered pharmacist) | compliance | launch |
| 10 | Check scroll film and banner carousel smoothness on a mid-range Android phone and a Retina Mac | no device harness here | home finish |
| 11 | A larger Sacuwin 100 photo | asked for by home review #2 (the 2× flyer) | design polish |
| 12 | ~~Confirm Bemptor-R40's MRP~~ Settled 2026-12-17: the owner's product list says ₹650 (now in the data) | — | — |
| 13 | Hyloage and Sysnet Ultra manufacturer names (unreadable on the photos) | Legal Metrology declaration on product pages | product pages |
| 14 | Confirm the rows where the owner's product list (2026-12-17) and the pack photo disagree, listed as the photo shows: Mucohelp (CR tablets, not a 200 ml bottle), Qcerin-50 (capsules), Sysnet Ultra (preservative), Qraft (suspension; bicarbonate unit), Glyciwin-M1/M2 (ER), Istaglip-M (film-coated), Dexmore-60 (MR), Irbepex-AM (amlodipine 2.5 mg). [catalogue.md](catalogue.md#flagged-rows-the-list-and-the-pack-photo-disagree) | catalogue accuracy | — |
| 15 | Pack photos (front, back with MRP, side) for the 19 products listed on the placeholder pack ([missing-products.md](missing-products.md)), and Aarvion photos for Caftop and Oloage-KT; manufacturer names for the products added on 2026-12-17 | placeholder and Win2Age swap; Legal Metrology on product pages | [swap](dev/runbooks/swap-a-product-photo.md) |
| 15a | **`pnpm catalogue:migrate` on each existing database** (local, any Preview) after the owner's list lands (#490, #493 and the docs PR): `--check` first, then the run; a conflict means staff changed that field, decide it in the admin | the seed is insert-only: without it an old database keeps the old MRPs, an active Bemptor-180, three areas coming soon and image paths whose files are gone | correct catalogue on that database |
| 16 | ~~Branch protection~~ Done 2026-11-19: the repo is public and protection is applied (see [decisions/repo.md](decisions/repo.md)) | — | — |
| 17 | Deleted-branch disclosure: merges #1–#15 used `gh pr merge --delete-branch`, deleting those head branches without asking. Merges since do not delete. Restore any with "Restore branch" on its PR page if wanted | owner's rule on remote branches | — |
| 18 | Approve the banner composites explicitly: the store v2 prototype was approved on 2026-11-18, but the Eye slide shows Win2Age packs | banners are live on the home page | — |
| 19 | Review the official logo now in `public/brand/` (#67; it replaced the redrawn draft and the "outlined wordmark" input) | brand use everywhere | header and footer |
| 20 | Legally reviewed product information copy (uses, storage, precautions) | sections are omitted until then (no claims) | product pages |
| 21 | Sacuwin leads the Heart care rail through `sortOrder` 0–2 (controller ruling, landed in #51); override if wanted, and review the other rulings in `rulings.md` | owner's override | — |
| 22 | Set `APP_URL` to the real site URL in the Production scope (H4 gate) | without it `metadataBase` falls back to localhost and Open Graph links point there | launch |
| 23 | Where personal data is stored and how long each kind is kept; then a legal review of the privacy policy | `/legal/privacy` shows "To be added" for both (DPDP Act retention limits); the H4 gate does not check page copy | launch |
| 24 | Limits on liability, and the governing law and jurisdiction, for the terms of use; then a legal review of the terms | `/legal/terms` shows "To be added" for both; the H4 gate does not check page copy | launch |
| 25 | **Blob stores:** create two private Vercel Blob stores, one connected to Production and one to Preview, never shared (Production in `bom1` if offered; data residency is the owner's legal call). Set `FILE_STORE=blob` in both scopes, at build time and run time; connecting a store sets `BLOB_READ_WRITE_TOKEN`. Never set `DEBUG` containing `blob` | prescription files need private, persistent storage; `pnpm vercel-build` refuses a Vercel build without it | every upload; previews and deploy |
| 26 | **`pnpm db:indexes` on each deploy target** (Preview first, then `aarvion_prod`), from a checkout with dev dependencies (`tsx`), after K+R and before its first deploy: it creates the `prescriptions` (`userId_createdAt_desc`, `status_createdAt`, `stagingId_unique`) and `rx_staging` (`expiresAt_ttl`) indexes. Re-run it on every deploy that adds an index (`ensureIndexes` is idempotent and matches by name). After H9's PRs, also drop the two superseded indexes by hand, once per database (`pnpm db:indexes --check` lists them as unregistered until then): `mongosh "$MONGODB_URI" --quiet --eval 'const d = db.getSiblingDB(process.env.MONGODB_DB); d.orders.dropIndex("status_updatedAt"); d.privacy_requests.dropIndex("userId_createdAt")'` (the replacements are `status_updatedAt_id` and `userId_createdAt_id`; [runbook](dev/runbooks/handle-a-privacy-request.md)) | idempotent finalise depends on `stagingId_unique`; the staging TTL cleans up abandoned slots | uploads |
| 27 | **Build command:** confirm the Vercel project runs `pnpm vercel-build` (the gate, then `next build`) with no dashboard override, and keep `check:rx-trace` (CI `build` job) a required check | a bypassed gate builds with `FILE_STORE=memory`; a lost trace ships uploads without pdf-lib | deploy |
| 28 | **Preview smoke (manual), after the first Preview deploy** (script in #268's PR body): upload a photo and a one-page PDF with `FILE_STORE=blob`, and an 8 MiB multi-page scan (times the PDF check, KR8 I1); View both; see only private `rx-staging/…` and `rx/…` keys in the Blob dashboard; confirm a public-access client upload into the private store is refused; confirm a second account's fetch of the file is 404 | e2e runs with memory files and direct uploads, so the Blob path and the store's privacy are only checked by hand | production deploy |
| 29 | **Safari / iOS and Android Chrome check** of the prescription file view (`/api/prescriptions/[id]/file`) for a photo and a PDF under the `sandbox` CSP | only Chromium and Firefox were checked | production deploy |
| 30 | **Copy approval:** the cart and prescription sentences in [owner/copy-approvals.md](owner/copy-approvals.md), including one pick between two wordings of the 10-pack limit | new customer copy not in the approved prototype | launch |
| 31 | **O21 gate follow-ups:** (a) the Razorpay test-key smoke on a preview (one paid order, one cancel with refund, the webhook delivered then re-sent from the dashboard and answered `duplicate`) needs owner action 6 first; (b) delete the stray remote branches `feat/order-rules-b`, `feat/order-rules-b2`, `feat/payment-gateway-contract`, `-a` and `-b` (deleting remote branches needs the owner's OK); (c) approve the new order strings in [owner/copy-approvals.md](owner/copy-approvals.md) ("Replaced by a newer order", "Showing your 50 most recent orders"), and rule on the open ones (the review button, "Placed <date>" on unpaid orders, a "Pharmacist check" tag on a no-prescription order, a refund-blocked sentence); (d) decide whether order lines should show the salt composition (the order snapshot does not store it) | the gate's visual pass and review left these to the owner | launch |
| 32 | **The price rule's wording (G10; the terms with counsel):** since the owner's list of 2026-12-17 the store says "Each price is the product’s MRP, less ₹20." in four places: the home medicines note (`src/components/home/rails.tsx`), the category band (`src/components/catalogue/category-view.tsx`), the category meta description (`src/app/(store)/category/[slug]/page.tsx`) and the terms' Prices section (`src/app/(store)/legal/terms/page.tsx`, contractual). It used to say "the MRP printed on the pack", which is no longer known to be true: MRPs now come from the owner's list, 19 products have no pack photo, and Bemptor-R40's old pack read ₹630 against the list's ₹650. Either approve the new wording (and have counsel confirm the terms sentence; then bump `POLICY_VERSION`), or confirm that every list MRP is the one printed on the pack, and the old wording can come back | the terms are a contract with the customer; MRP is a Legal Metrology figure | launch |
| 33 | **Schedule H (prescription only) for products often sold over the counter:** Imecal-XT (calcium, vitamin D3 and B vitamins), Qraft (alginate antacid suspension) and the lubricant eye drops (Hyloage, Hyloage-PG, Sysnet Ultra) are listed as Schedule H, `rxRequired: true`, like the rest of the list (controller ruling R8). Confirm the schedule printed on each pack, with counsel; an OTC product changes in `data/products.json` (`schedule`, `rxRequired`) and the cart then sells it without a prescription | a wrong schedule either blocks a legal sale or sells an Rx medicine without one | catalogue accuracy |
| 34 | **A "photo to come" caption on placeholder products?** The 19 products on the placeholder pack show a plain Aarvion carton with their name, strength and price around it, and no caption. Say whether the product page should add a line such as "Pack photo to come" (new copy, G10) | a shopper may read the carton as the real pack | placeholder product pages |
| 35 | **The home page's "Looking for another Aarvion medicine?" card:** it sat beside the shared rail of single-product areas; since every area now has two or more products there is no shared rail, so the card no longer shows. Say whether it should come back (for example after the last rail) | a search and contact prompt the home page lost | home |
| 36 | **Bulk-order enquiries (B1), owner decisions:** (a) which inbox receives them: set `ENQUIRY_INBOX` in Production (the production gate refuses it unset); (b) how long an enquiry is kept: 180 days by default (`ENQUIRY_RETENTION_DAYS` in `src/server/privacy/inventory.ts`); (c) whether the buyer gets an acknowledgement email: off by default (none is sent); (d) the new copy in [owner/copy-approvals.md](owner/copy-approvals.md) ("B1"); (e) **who sees buyers' details:** operations staff, as well as admins, can read each enquiry's name, phone, email and request on the staff Enquiries page (`enquiries.read`; every read is audited with the ids shown). Confirm, or say to restrict it to admins | defaults are the controller's; the plan marks each **owner** | launch |
| 37 | **Grant the first admin on each database** (local, each Preview, `aarvion_prod`): `pnpm -s staff grant --id <phone or email> --role admin --name "<name>"` against that database after `pnpm db:indexes` and `pnpm seed` (add `--confirm-production` on `aarvion_prod`; the person need not have an account yet), then they sign in with the OTP; grant pharmacists and operations staff the same way ([runbook](dev/runbooks/manage-staff.md)). Roles change only from the command line (ruling); the CLI refuses to demote or suspend the last active admin | nobody can open `/admin` until a role is granted | staff work on every database |
| 38 | **Each pharmacist's name and registration number** (`pnpm -s staff profile`, see the runbook) | an Rx decision copies the reviewer's name and registration number onto the prescription; a pharmacist without a number gets 403 `pharmacist_reg_required` and cannot approve or reject | Rx review |
| 39 | **Real Safari check of the admin Rx viewer** on the first Preview (distinct from row 29's customer file route): open a photo and a multi-page PDF on `/admin/prescriptions/[id]` in Safari on a Mac and an iPhone; `curl -sI <preview>/admin-viewer/pdfjs/pdf.min.mjs` answers 200; `curl -sI <preview>/admin/x` shows exactly one `Content-Security-Policy` with a fresh nonce per call (H16 preview smoke) | CI runs the viewer in Chromium, Firefox and WebKit, not real Safari; two CSPs would stop the admin from loading | production deploy |
| 40 | **Confirm two Phase D rulings:** the viewer runs pdf.js scripts in an opaque-origin sandboxed frame (`sandbox="allow-scripts"`, never `allow-same-origin`), and staff roles are managed only from the command line (the Staff page is read-only). Both are in `decisions/rulings.md`, "Phase D plan" | the K+R "sandboxed iframe" requirement was interpreted, and a web role editor was ruled out | — |
| 41 | **Courier returns and out-of-stock after packing (D24 I2): built on the controller's defaults, awaiting your confirmation** (`feat/orders-rto`). Staff may now cancel a packed order only as out of stock (a paid one is refunded in full), and a shipped order the courier brought back is "Returned to sender": cancelled with reason `rto`, a prepaid one refunded in full, a COD one with no cash to collect (no COD queue expects it). The customer gets a NEW message for each (SMS and email) and the order page says why. Confirm or change: (a) the two rules, including that a packed order takes no other cancel reason and that RTO always refunds in full (no deduction for the courier's return charge); (b) the NEW copy in [owner/copy-approvals.md](owner/copy-approvals.md) ("D24 I2"); (c) then register the two new DLT templates `out_of_stock` and `returned_to_sender` and add their ids to `MSG91_TEMPLATES` ([runbook](dev/runbooks/register-sms-templates.md)); until then those SMS are skipped and the email still goes | a refused parcel would be marked "delivered" (a false message) and could not be refunded; a wrong default refunds money the owner meant to keep | launch |
| 42 | **Phase D copy and data rulings:** approve the NEW staff and customer strings in [owner/copy-approvals.md](owner/copy-approvals.md) (the "Phase D" sections, including the therapeutic-claims list and its Hindi terms, "Therapy area", the Rx viewer's "Ask the customer for a new upload", the swap banners and the ₹404 default MRP tick); say whether a rejected prescription should cancel an order already on hold at once (today it waits for the 7-day auto-cancel); and, after the D24 server fixes land, drop the old `audit_logs` index `at_desc` by hand once `pnpm db:indexes --check` lists it as unregistered (the `orders.status_updatedAt` drop is already in row 26) | owner approves all copy; the hold question changes when a refund starts | launch |

## What is next

Phases K (cart) and R (prescriptions) are complete apart from the KR8 fix wave:
[superpowers/plans/2026-11-27-phase-kr-cart-prescriptions.md](superpowers/plans/2026-11-27-phase-kr-cart-prescriptions.md).
O and N have plans; the other phases each get their own plan under `docs/superpowers/plans/`
before work starts. Scope comes from the [project plan](plan/project-plan.md)
(Stage 5 phase table) and `docs/requirements.md`; obligations already carried are listed per phase. O is in flight, N, D and H are planned, and P is built (see "In flight").

| Phase | Ships | Carried obligations (where recorded) |
| --- | --- | --- |
| **K** Cart | done (#179–#266) | carries below, under O, P and H |
| **R** Prescriptions | done (#180–#268) | carries below, under O, N, D, P and H |
| **O** Orders and payments ([plan](superpowers/plans/2026-11-28-phase-o-orders-payments.md); the handoff's O2 is the plan's O6, O5 is O4) | O2 COD placement (idempotent, priced on the server); checkout stepper and reduced checkout header; order history; Razorpay order + verify; webhook; reconcile cron | O2 judges the Rx at `createdAt` and passes server time as `ctx.at`; `hold` is staff-only; customer cancel only until packed; `refund_pending` in the same write as the hold; idempotent refunds; decide whether a refund is deferred while on hold (F16); COD ≤ ₹5,000; replace the fake gateway with a contract-tested fake (phase-ca-ledger, phase-f-ledger "Parked … O5"); from K+R: `placeOrder` prices with `readCart`, `getPurchasableBySlugs` and `cartTotals`, never the client; the checkout Rx step uses `listRxForUser` and `rxView` (valid ones only) and R's upload flow; `/checkout` leaves `PENDING_ROUTES`; the cart empty state gains "Reorder a past order"; checkout stays lazy on its own route, since first-load headroom is about 320 B locally and 65–70 B in CI (KR8 M11) |
| **N** Notifications ([plan](superpowers/plans/2026-11-28-phase-n-notifications.md)) | outbox and cron; MSG91 SMS; Resend email and templates; event wiring; the `rx-staging/` and orphaned `rx/` file sweep | adapters keep OTP codes out of logs; DLT templates; messages never carry prescription content (phase-ca-ledger "Carry → N phase"); from K+R: sweep `rx-staging/` blobs older than 1 h and `rx/` files with no record; restore "We’ll text you when it’s done."; Rx approved and rejected messages carry only the reason code's generic copy, never the staff note |
| **D** Admin ([plan](superpowers/plans/2026-11-30-phase-d-admin.md)) | built (#364–#507; the D24 fix wave in flight, D23 invoices wait for owner action 8, the courier-return flow for owner action 41): shell and roles; Rx review API and UI; orders API and UI; products API and UI (MRP edit, photo swap, "needs photo swap" filter) | every MRP, photo, active or category write calls `revalidateCatalogue()`; category names admin-editable; D1 creates staff users and revokes a user's sessions on a role change; a user status (block or delete) honoured by verify and `getAuth`; prototype carries: `AAR-` order ids, ship URL with AWB over https, Rx re-check on confirm/pack/ship, required match attestation on approve, append-only audit trail UI, confirm MRP changes over 25 %, confirm deactivation (UI plan "After this plan"; phase-ca-ledger "Carry → H2/D"; the admin prototype review, recorded here); from K+R: **pharmacist PDFs only through pdf.js with scripting off in a sandboxed iframe** (hard requirement), the Rx queue on `status_createdAt`, `reviewRx` + `applyRxReview`, staff file reads with `rx.view` audit, linked orders moved on approve or reject; the returns flow |
| **P** Account ([plan](superpowers/plans/2026-11-30-phase-p-account.md); tasks P1–P12) | done (#366–#499; owner gates PG1, PG2 open): `/account`: track an order, profile, addresses, marketing opt-out, data download and deletion; Sign out under the account rail (done: P5) | DPDP rights (requirements §10); deploy blocker 6; from K+R: wrap `/account/prescriptions` in the tab rail; `RxPage` clears its list on sign-out; copy for a 401 that empties the cart; deletion removes `rx/<userId>/` files and the `carts` doc; decide taps made before `CartSync` mounts in a fresh signed-in tab (KR8 M7) |
| **H** Hardening and deploy ([plan](superpowers/plans/2026-11-30-phase-h-hardening.md)) | security headers (CSP) and log redaction; privacy rights and retention; Lighthouse CI; H4 production gates; index drift detection; H5 production deploy and runbook | H4's production gate is built (build and boot; database, legal fields, `PENDING_ROUTES`, `APP_URL`, providers) and H1's security headers are in; production `db:indexes` needs dev dependencies (tsx); parked minors: health failure logging, pingDb timeout log, test env restore, the double build in e2e, stale `public/products` file and hash checks; from K+R: CSP `connect-src` must allow the Vercel Blob API host (KR8 M8); a per-process image re-encode queue or `sharp.concurrency(1)`, measured on Preview (KR8 M9); the first-load budget-recovery task (a framework chunk audit, KR8 M11); triage the unit and e2e flakes seen under parallel load (heavy image tests, one unidentified e2e failure); PDF active content in compressed streams and retained PDF metadata; Blob data residency; the Preview smoke and Safari check (owner actions 28, 29) ([deploy.md](dev/deploy.md#production-gates); phase-f-ledger and phase-ca-ledger "Parked … Phase H") |

## Known issues

- **Production cannot serve logins yet:** the real providers (`msg91`, `resend`, `razorpay`)
  are accepted by the env schema but throw "not implemented yet"; mocks are refused in
  production. Built in N and O. Prescription uploads need the private Blob stores and
  `pnpm vercel-build` (owner actions 25–27).
- **The repository is public** (since 2026-11-19): keep secrets and personal data out of every file and commit.
- **`MONGODB_DB=aarvion_prod` is asserted by the production gate** (H4) at build and at boot
  when `VERCEL_ENV=production`; keep every mocks-enabled preview on a different database name.
- **Insert-only seed:** changes to existing products or categories in the JSON or code do not
  reach existing databases; the runbooks give the targeted updates.
- **Third-party lockout (F11):** someone who knows a phone or email can still lock that user out
  of login for 24 h, at the cost of two real OTP sends each (accepted risk). A timing difference
  between a mismatch and a missing challenge is also accepted.
- No user status (disabled or deleted) exists; a hard-deleted user re-registers on the next
  verify (carried to H2/D).
- No index drift detection: `ensureIndexes` matches by name only (phase H).
- A prepaid order put on hold with its refund executed can only be cancelled (F16; O2 decides).
- Two local `pnpm test:int` runs at once share port blocks and retry (slower, not failing).
  CI's `int` job timed out once on `tests/int/auth-otp-verify.test.ts` (#47, passed on rerun), and
  `MongoMemoryServer` startup failures (`ECONNREFUSED` on its port) recur locally when several
  worktrees run int tests at once: rerun; CI is unaffected.
- Vitest prints a warning that `vitest.config.ts` is ESM loaded as CommonJS (no `"type":
  "module"` in `package.json`); harmless.
- The UI plan's Global Constraints exclude "docs" from the PR size, but `scripts/pr-size.ts`
  does not, and the owner keeps it that way (2026-11-18): split big docs PRs like code PRs.
- The prototype generator `design/prototype/src/build.mjs` has a header comment saying % off is
  rounded while the code floors (the code is right).
- Some docs say "8 Win2Age products"; the data has 7 `win2age` and 1 `unbranded` (Caftop).

## How to resume (for an agent, on any machine)

1. Read [AGENTS.md](../AGENTS.md), this page, [dev/README.md](dev/README.md) and the
   [project plan](plan/project-plan.md).
2. See what changed since "Current state" was written:
   `git fetch origin && git log --oneline e95f469..origin/main` (the `main` commit this page was last refreshed at), `gh pr list --state open`, and
   the `[Unreleased]` section of the CHANGELOG. Update "Current state" first if it is stale.
3. Find each task's status by matching merged and open PR branch names against the task table
   (the plan names every branch), and read new rulings in `docs/decisions/rulings.md`. If you
   are the controller on its own machine, its gitignored ledger has more detail.
4. Make a worktree from fresh `main` for your task:
   `git worktree add ../aarvion-<task> -b <type/short-desc> origin/main`, then `pnpm install` and
   the full local check, to start from green.
5. Take the next task whose dependencies are merged ("Order and dependencies" in the plan). Follow
   its steps: failing tests first, the GATE, the VISUAL check for UI tasks.
6. Open the PR (What / Why / How tested / Risks and rollback), wait with
   `gh pr checks <n> --watch --interval 20`, and get a review. Merge only through
   `scripts/merge-gate.sh` and only if you are authorised; otherwise ask.
7. In the same PR: a CHANGELOG line, docs under `docs/dev/`, and this page's "Current state".
8. Blocked on the owner? Add it to "Open owner actions", say so in your report, and continue with
   tasks that do not depend on it.

## Where everything lives

| Artefact | Location |
| --- | --- |
| Rules for agents | [AGENTS.md](../AGENTS.md), [CLAUDE.md](../CLAUDE.md) |
| Developer docs and runbooks | [docs/dev/](dev/README.md) |
| State and history | this page; [CHANGELOG.md](../CHANGELOG.md); `git log`; merged PRs on GitHub. [progress.md](progress.md) is retired and points here |
| Project plan | [plan/project-plan.md](plan/project-plan.md): context, owner decisions, Stages 0–6, the phase table, owner inputs |
| Phase plans | [superpowers/plans/](superpowers/plans/) |
| Product and requirements | [PRODUCT.md](../PRODUCT.md), [requirements.md](requirements.md), [catalogue.md](catalogue.md), [missing-products.md](missing-products.md) |
| Decisions and ledgers | [decisions/](decisions/): `rulings.md`, `stack.md`, `db.md`, `environments.md`, `repo.md`, and one ledger per finished phase (`phase-f-ledger.md`, `phase-ca-ledger.md`, `phase-ui-ledger.md`, `phase-kr-ledger.md`) |
| Owner approvals | [owner/copy-approvals.md](owner/copy-approvals.md): customer copy awaiting approval |
| Design system | [DESIGN.md](../DESIGN.md), `.impeccable/design.json`, surface briefs in `.impeccable/surfaces/`, [design/direction-round-1.md](design/direction-round-1.md), review pages in [review/](review/) |
| Prototype | [design/prototype/](../design/prototype/) (generator in `design/prototype/src/`); published copy https://claude.ai/artifact/BCPDh3iJPP6asGvRz3xJkc |
| Seed data and images | `data/products.json`, `data/product-images.json`, `data/source/`, `assets/products/{original,cutout}/`, `public/products/` |
| Brand | the official logo in `public/brand/` (served, with a usage README); masters and source in `assets/brand/official/`; app icons in `src/app/`; generator `scripts/trace_logo.py` |
| Banners and foil | round-1 scenes `assets/banners/round1/`; store scenes and `PROVENANCE.md` in `assets/banners/store/`; composites in `design/prototype/assets/banners/`; served copies with sidecars in `public/banners/` and `public/foil/`; image generation ran in the owner's Figma file `dlvnZAbqR9Vbnk3Sg7Eixi` |
| Fonts | sources and licences in `assets/fonts/`; subsets in `src/fonts/` |
| Scripts | `scripts/merge-gate.sh` (the merge gate), `scripts/shoot.mjs` (screenshots), `scripts/trace_logo.py` (logo), `scripts/*.ts` (pr-size, images, seed, indexes, fonts), `scripts/*.py` (foil, cutouts, banners, flyer, Stage 0 docs) |
| CI | `.github/workflows/`, `.github/dependabot.yml`, runs and artifacts on GitHub Actions |
