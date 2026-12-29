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

**The store has been live since 2026-12-20 at <https://aarvionpharmaceuticals.com>; merging to `main`
deploys it.** As of 2026-12-28, `main` is at #580. What is on: sign-in by email code or Google (#563 to
#568, #570, #572), cash on delivery, email through Resend, hourly encrypted database backups (#569, #571).
What is off: SMS (`SMS_PROVIDER=none`, until the owner registers with DLT and MSG91) and online payment,
with its 10% discount (until the Razorpay live keys). Since launch: no opening hours on the site (#573),
"Bulk orders" in the header (#574) and on phones too (#580).

What happened on 2026-12-19, before launch (details in
[review/2026-12-19-final-pass.md](review/2026-12-19-final-pass.md)):

- **Security review** of the whole codebase, then a second pass over everything changed since: nothing
  reportable in either; the dependency audit is clean (#529). Not covered: live providers and hosting.
- **Four testers drove every flow**; what they found is fixed (#532, #533, #534, #541, #542, #546).
- **The owner's decisions are built:** legal details, policies and 6-month retention (#536, #540, #544);
  one admin role, and a rejected prescription cancels and refunds at once (#537, #538, #539, #543,
  #547); 30% off MRP sold in packs of at least 30 tablets (#545, #548, #549, #552); a further 10% off
  for paying online (#550); banner provenance out of `public/` (#535).
- **Product facts** checked against 1mg's Aarvion listing (#551; questions in row 48).
- **Final check** of the finished build by three testers in WebKit and Chromium: no blockers; every
  price, pack and total right for all 51 products. What they found is fixed (#553, #554, #555). Left as they
  are: search forgives typos in brand names, not in salt names; on a reload or a typed address, cart
  changes still queued behind the one being saved can be lost (Checkout itself waits for them).

### Owner decisions, 2026-12-19 (binding; they replace older defaults)

The owner answered the launch questions after talking to counsel in India.

- **Legal model (row 9): (a)** Aarvion holds the drug licence and sells directly; **Aarvion issues
  the GST invoice** (row 8).
- **Shown on the site (row 7):** drug licence number `WLF21B2025DL000397`, GSTIN `07AROPK1998E1ZD`,
  customer care `aarvionpharmaceuticals@gmail.com`, `+91 99119 70955` (no opening hours: removed by the owner on 2026-12-20). **Not shown**
  (counsel: not required): a pharmacist's name or registration, a grievance officer. The store's address
  (Plot No. 70, Patparganj) **is shown** (owner, later the same day). To check with counsel: the `WLF21B` prefix usually marks a wholesale
  licence (Form 21B); online retail to patients normally runs on retail licences (Forms 20 and 21).
- **Razorpay KYC is done** (row 6).
- **Retention (row 23):** keep personal data up to 6 months (longer only where a law requires it);
  storage locations are flexible; **prescriptions stay in India** (row 25: the Production Blob store in
  Mumbai, or an India-region store if Vercel does not offer it).
- **Terms (row 24):** jurisdiction Delhi; the controller drafts the liability clause and the rest from
  comparable Indian online pharmacies.
- **Pricing (row 32, superseded; built, D2 and D3):** there is no ₹20 discount. A flat **30% off MRP**, shown on the
  product page and applied at checkout; **an extra 10% off prepaid orders**; **delivery free** either
  way. **Minimum sale 30 tablets:** a strip of 15 sells as 2 strips, a strip of 10 as 3
  (ceil(30 / tablets per strip)); bottles and other packs from 1. The product page shows the price for
  that unit with the discount, and the cart enforces the minimum.
- **Returns and out of stock (row 41):** rules and copy confirmed. The owner registers
  the DLT templates (pending; all 11 texts are in [the runbook](dev/runbooks/register-sms-templates.md)).
- **SMS put off (2026-12-19):** DLT and MSG91 registration wait. The store launches with
  `SMS_PROVIDER=none`: customers and staff sign in by email only and pages name email alone (server
  #563, pages #565). Turning SMS on is configuration and a redeploy
  ([runbook](dev/runbooks/register-sms-templates.md), step 5). Staff are granted by email meanwhile.
- **Rejected prescription on a held order (row 42):** cancel (and refund if paid) **immediately**
  (built, D4).
- **Roles (row 40):** one simple **admin role with full access**, including prescription decisions;
  the sandboxed viewer and command-line role changes stay as built.
- **Bulk enquiries (row 36):** inbox `aarvionpharmaceuticals@gmail.com`; keep 6 months; the buyer
  gets an acknowledgement email (built, D1); operations visibility as built.
- **Copy, banners, logo (rows 18, 19, 30, 42):** approved. **Placeholder caption (row 34):** none.
  Small calls delegated (rows 21, 35): Sacuwin stays first; the "Looking for another" card stays out.
- **Banner provenance JSON:** moved out of `public/` (row 45, done).
- **Pending on the owner:** HSN codes and GST rates (do not block launch), Schedule H vs OTC (row 33),
  the Atlas tier and backups (row 43), DLT registration of the 11 templates (row 41; no longer blocks launch, SMS starts off), photos (row 15),
  manufacturer names (rows 13, 15), list-vs-photo checks (row 14), product information copy (row 20),
  Hindi claim terms (row 42).

### Before 2026-12-19

**As of 2026-12-18, `main` is at `ba4da32b` (#521). Every planned phase is built; nothing is
deployed.** The UI phase, K+R, O (orders and payments), N (notifications), D (admin), P (customer
account), B1 (bulk-order enquiries) and H (hardening) are complete, each with its finish-review
gate; the execution ledgers are in [decisions/](decisions/) (`phase-<x>-ledger.md`). The courier-return
and out-of-stock flow (D24 I2) landed in #520 and #521 and waits for the owner's confirmation (row 41).

Phase H's finish review (H16: 0 Critical, 3 Important, 21 Minor) passed every check and is being
fixed in six PRs: the production gate now runs the whole env schema (#522), the launch-operations
docs (this PR: [back-up-and-restore.md](dev/runbooks/back-up-and-restore.md) and the
[H17 owner checklist](dev/runbooks/deploy-to-production.md#h17-owner-checklist)), the privacy
minors, the flake triage, the remaining cleanups and a formatting chore. One more change is held on
the branch `fix/admin-csp-single-header`: it is merged only if a Preview shows two CSP headers on
`/admin` (H16 I2). **What is left is the owner's:** the gates G1–G14 and the H17 checklist (Atlas
with backups, Vercel, Blob, DLT, Resend, Razorpay, the legal facts and the Preview checks), then the
first deploy by [the runbook](dev/runbooks/deploy-to-production.md).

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

### Phases and ledgers

Each phase's plan is under [superpowers/plans/](superpowers/plans/), its provisional rulings in
`decisions/rulings.md` ("Phase <x> plan"), and its execution ledger and execution rulings in
`decisions/phase-<x>-ledger.md` and `rulings.md` ("Phase <x> execution rulings"):

- **K+R** (cart and prescriptions), **O** (orders and payments), **N** (notifications): complete.
  The live smokes of O and N wait for the owner (a Razorpay test-key order, a cancel with refund
  and the webhook re-sent as `duplicate`; one real email and one real SMS per template).
- **D** (admin, D1–D24, #364 to #520): staff sign in through `/login?next=/admin` with a role
  granted by `pnpm -s staff`; dashboard, Rx queue and the sandboxed pdf.js viewer, orders with
  every staff action (including out of stock and returned to sender), the payment, refund, return,
  COD and Rx-lapsed queues, products and therapy areas, failed notifications, enquiries, the audit
  trail and the read-only staff list. D23 invoices wait for owner action 8.
- **P** (customer account, P1–P12): the account rail with Sign out, profile and sign-in channels,
  addresses, orders and the privacy section. Open for the owner: PG1 (copy) and PG2 (rulings).
- **B1** (bulk-order enquiries): the `/bulk-orders` page, the inbox email and the staff page.
- **H** (hardening, H1–H16; H6 struck, H17 is the owner's first deploy): security headers and the
  admin nonce CSP, the redacting logger, the production gate, the data export, deletion requests
  and the erase, retention, index drift detection, the image queue, axe and 360 px checks,
  Lighthouse CI on Previews, the first-load budgets and the deploy runbook and smoke script.
  Ledger: [decisions/phase-h-ledger.md](decisions/phase-h-ledger.md); rulings in `rulings.md`,
  "Phase H plan" and "Phase H execution rulings".

The controller keeps a per-phase execution ledger in the gitignored `.superpowers/sdd/<plan>/`
of its build checkout. **At the end of each phase it is persisted to `docs/decisions/`** with local
paths, worktree names and agent ids redacted (the repo is public), and its rulings are copied into
`docs/decisions/rulings.md`.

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
   verified sender domain (owner actions 2 and 3). The owner put off DLT and MSG91 (2026-12-19):
   launch with `SMS_PROVIDER=none` (email sign-in only), so only Resend blocks sign-in; mocks are
   refused in production.
2. **Legal facts are in** (D1): the drug licence, GSTIN, customer care, storage, retention, liability
   and governing law. The H4 gate no longer refuses on `SITE_CONFIG`, so a production build passes
   once its env is right. Counsel still confirms the licence (row 7).
3. **Startup assertions (enforced by the H4 gate):** with `VERCEL_ENV=production` the gate refuses
   a `MONGODB_DB` other than `aarvion_prod` (or a URI path naming another database), and an
   `APP_URL` that is unset, not `https` or a loopback or `.localhost` host, at build and at boot.
   It also refuses any key the env schema refuses (for example an `EMAIL_REPLY_TO` that is not an
   email), naming the key only (H16 I1).
4. **Security headers are in** (H1, `src/config/security-headers.ts`): CSP per route class,
   `frame-ancestors 'none'`, `nosniff`, HSTS without `preload`. Still to prove on a Preview: exactly
   one CSP on `/admin` (owner action 39; if two, merge `fix/admin-csp-single-header`).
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
8. **Repo hygiene before launch:** the provenance sidecars are out of `public/` (row 45); the
   "Where everything lives" table below still names the owner's Figma file key (access needs
   Figma permission): move or redact; decide log retention for the search `q` parameter (it
   travels in the URL).
9. **Watch after launch:** search, `/api/products`, OTP send and the guest cart quote
   (`/api/cart/quote`, 60 a minute) are rate limited per IPv4 bucket;
   mobile carrier NAT can put many shoppers behind one address, so watch the 429 rate.

10. **K+R deploy prerequisites** (owner actions 25–30 below): the Blob stores, `pnpm db:indexes`
    on every target, the build command, the Preview smoke, the Safari check and the copy
    approval. Finalise also needs a replica set (Atlas has one; a standalone `mongod` fails every
    upload), and Functions memory stays at Standard (2 GB) or above.

11. **Backups and alerts** (H16 I3, owner action 43): an Atlas tier with continuous backup and
    point-in-time restore, one restore drill, and named alert recipients
    ([runbook](dev/runbooks/back-up-and-restore.md)). Orders and referenced prescriptions are kept
    by law and exist nowhere else.

UI plan tasks: all 44 are merged; K+R's 14 tasks are merged. The ledgers have the per-task record.

### Open owner actions and blockers

| # | Item | Why it matters | Blocks |
| --- | --- | --- | --- |
| 1 | **Reseed existing databases after #51:** follow README "Reseeding after the category rename" in each database seeded before #51 (local dev, and any preview): `db.categories.deleteMany({})` then `pnpm seed`, then the per-slug `updateOne` of product `sortOrder`. Never `db.products.deleteMany({})` outside a fresh or local database with no admin edits, orders or carts | the seed is insert-only, so old names and Bemptor-first order stay | correct category names and shelf order |
| 2 | A domain, verified in Resend (SPF, DKIM and DMARC), with open and click tracking switched off; then `RESEND_API_KEY` and `EMAIL_FROM` on that domain (not `resend.dev`) | email OTP and the order emails need a verified sender; the emails carry no images and no tracking | email in production (N) |
| 3 | DLT registration with MSG91: the entity, the six-letter header, the **11 templates** (`otp`, `order_placed`, `rx_approved`, `rx_rejected`, `shipped`, `delivered`, `cancelled`, `refunded`, `out_of_stock`, `returned_to_sender`, `on_hold`) copied word for word from [dev/runbooks/register-sms-templates.md](dev/runbooks/register-sms-templates.md), and the **site URL whitelisted** (the `APP_URL` origin plus `/order/`: every SMS links only to `<APP_URL>/order/<number>`); name each MSG91 template variable exactly as the runbook says; then `MSG91_AUTH_KEY`, `MSG91_SENDER_ID` and the template ids in `MSG91_TEMPLATES` (MSG91's own 24-character ids, not the DLT numbers); only `otp` is needed to launch. Two open risks (runbook, checked 2026-12-19): `shipped` has four variables where two are allowed (proposed wording in `copy-approvals.md`), and the link's dynamic path may need a `?` form; MSG91's IP security must be off or on Vercel Static IPs | required by Indian law for any SMS; typically 2 to 3 weeks; a template whose text differs from what is registered is rejected | SMS OTP and order SMS (N) |
| 4 | Vercel Pro team, linked to GitHub | Hobby is non-commercial. Also (Lighthouse CI, `docs/dev/ci.md`): keep Git Fork Protection on and never authorize a fork deployment without reading its `.github/` diff; create a separate bypass secret for Lighthouse (not the one exposed to deployments) as `LHCI_BYPASS_SECRET` in a GitHub Environment named `lighthouse` whose deployment branches are the default branch only (not a repository secret); set the variable `LIGHTHOUSE_PREVIEW_HOST_SUFFIX` (`-<team-slug>.vercel.app`) | previews and deploy |
| 5 | MongoDB Atlas, Mumbai; then seed each Vercel database with `pnpm db:indexes && pnpm seed` (**Preview first**, since the `(store)` layout reads the catalogue for the footer; `aarvion_prod` before the first deploy) | every build reads the catalogue (the footer's categories), so an unseeded scope fails closed | previews and deploy |
| 6 | ~~Razorpay KYC~~ **KYC done (owner, 2026-12-19).** At deploy: live keys in Production, **automatic capture** on, and a webhook to `/api/payments/webhook` (events `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed`) with its secret in `RAZORPAY_WEBHOOK_SECRET` ([setup](dev/setup.md)) | online payments | prepaid checkout |
| 7 | **Decided 2026-12-19:** show drug licence `WLF21B2025DL000397`, GSTIN `07AROPK1998E1ZD` and customer care (`aarvionpharmaceuticals@gmail.com`, `+91 99119 70955`; the 9 AM to 5 PM hours were removed by the owner on 2026-12-20); **do not show** a pharmacist or a grievance officer; **Built (D1).** **The store's address is shown** in the footer, contact, complaints, terms, privacy and product pages (owner, later on 2026-12-19: #557 put it back). **Confirmed 2026-12-19 (owner): Aarvion may sell these medicines at retail online.** If the retail licence (Forms 20 and 21) has its own number, send it: the number shown has a prefix usually used for wholesale (Form 21B). Background: **ask counsel whether Aarvion also holds Forms 20 and 21:** the Delhi drugs department's own pages describe Form 21B as a wholesale licence for Schedule C and C(1) drugs, and Forms 20 and 21 as the retail licences ([source](https://drugs.delhi.gov.in/drugs/procedures-obtaining-licences)) | legal display; the H4 gate | launch |
| 8 | **Seller decided 2026-12-19: Aarvion.** **Pending (owner, not blocking launch):** HSN code and GST rate per product from the CA; the D23 invoice build waits for them | invoices | order invoices (D23) |
| 9 | **Decided 2026-12-19: model (a)**, Aarvion holds the drug licence and sells directly (see row 7's licence note) | compliance | — |
| 10 | Check scroll film and banner carousel smoothness on a mid-range Android phone and a Retina Mac | no device harness here | home finish |
| 11 | A larger Sacuwin 100 photo | asked for by home review #2 (the 2× flyer) | design polish |
| 12 | ~~Confirm Bemptor-R40's MRP~~ Settled 2026-12-17: the owner's product list says ₹650 (now in the data) | — | — |
| 13 | **Pending (owner):** Hyloage and Sysnet Ultra manufacturer names (unreadable on the photos). Added 2026-12-19 from 1mg's Aarvion listing, to confirm against a current pack: Qcerin-50 (Sarv Pharmaceuticals), Qraft (Marvellon Pharmaceuticals), Natesure Plus (Stafford Laboratories) and Hyloage-PG (Appasamy Occular Device) | Legal Metrology declaration on product pages | product pages |
| 14 | **Pending (owner):** Confirm the rows where the owner's product list (2026-12-17) and the pack photo disagree, listed as the photo shows: Sysnet Ultra (preservative), Glyciwin-M1/M2 (ER), Istaglip-M (film-coated; 1mg says only "Tablet"), Irbepex-AM (amlodipine 2.5 mg). **Settled 2026-12-19 from 1mg's Aarvion listing:** Mucohelp (CR tablets, strip of 10; PlatinumRx agrees), Qcerin-50 (capsule), Qraft (oral suspension, 133.5 mg bicarbonate per 5 ml) and Dexmore-60 (MR capsule). 1mg calls the three Natesure products "Tablet SR" but the owner's pack photos say "Tablets", so the pack wording stays. [catalogue.md](catalogue.md#flagged-rows-the-list-and-the-pack-photo-disagree) | catalogue accuracy | — |
| 15 | **Pending (owner):** Pack photos (front, back with MRP, side) for the 21 products listed on the placeholder pack ([missing-products.md](missing-products.md)), Caftop and Oloage-KT included (on the placeholder since 2026-12-19); manufacturer names for the products added on 2026-12-17 (four are now in from 1mg, row 13) | placeholder and Win2Age swap; Legal Metrology on product pages | [swap](dev/runbooks/swap-a-product-photo.md) |
| 15a | **`pnpm catalogue:migrate` on each existing database** (local, any Preview) after the owner's list lands (#490, #493 and the docs PR), and again after the owner-photos change (Caftop and Oloage-KT to the placeholder) and the store-facts change (`catalogue-store-facts-2026-12-19`, four manufacturers and notes): `--check` first, then the run; a conflict means staff changed that field, decide it in the admin | the seed is insert-only: without it an old database keeps the old MRPs, an active Bemptor-180, three areas coming soon and image paths whose files are gone | correct catalogue on that database |
| 16 | ~~Branch protection~~ Done 2026-11-19: the repo is public and protection is applied (see [decisions/repo.md](decisions/repo.md)) | — | — |
| 17 | Deleted-branch disclosure: merges #1–#15 used `gh pr merge --delete-branch`, deleting those head branches without asking. Merges since do not delete. Restore any with "Restore branch" on its PR page if wanted | owner's rule on remote branches | — |
| 18 | **Approved 2026-12-19** (owner). The Eye slide shows the owner's Hyloage, Hyloage-PG and Sysnet Ultra photos, drawn solid like the Sacuwin slide (#530); no photo shows Win2Age. The design prototype (`design/prototype/index.html`, `src/index.src.html`) is stale here (old eye line and alt, old Eye tile, the removed Win2Age FAQ); the storefront is the source of truth | — | — |
| 19 | **Approved 2026-12-19** (owner): the official logo in `public/brand/` (#67) | — | — |
| 20 | **Pending (owner):** legally reviewed product information copy (uses, storage, precautions) | sections stay omitted until then (no claims); not a launch blocker | product pages |
| 21 | **Kept 2026-12-19** (owner delegated): Sacuwin leads the Heart care rail through `sortOrder` 0–2 (#51) | — | — |
| 22 | Set `APP_URL` to the real site URL in the Production scope (H4 gate) | without it `metadataBase` falls back to localhost and Open Graph links point there | launch |
| 23 | **Decided 2026-12-19:** keep personal data up to 6 months, longer only where a law requires it (e.g. tax records); storage is the controller's call (MongoDB Atlas Mumbai, Vercel Blob in India, the email/SMS providers, Razorpay). **Built (D1):** `/legal/privacy` lists every kind of data from the inventory; unused prescriptions, closed deletion requests and sign-in log rows now go after 180 days; orders, the prescriptions they use and their audit rows (8 years) stay. Counsel may review | DPDP retention | launch |
| 24 | **Decided 2026-12-19:** governing law India, courts at Delhi; **built (D1)**, with a liability clause that keeps every right the law protects; counsel may review | contract with the customer | launch |
| 25 | **Blob stores:** create two private Vercel Blob stores, one connected to Production and one to Preview, never shared (Production in `bom1` if offered; data residency is the owner's legal call). Set `FILE_STORE=blob` in both scopes, at build time and run time; connecting a store sets `BLOB_READ_WRITE_TOKEN`. Never set `DEBUG` containing `blob` | prescription files need private, persistent storage; `pnpm vercel-build` refuses a Vercel build without it | every upload; previews and deploy |
| 26 | **`pnpm db:indexes` on each deploy target** (Preview first, then `aarvion_prod`), from a checkout with dev dependencies (`tsx`), after K+R and before its first deploy: it creates the `prescriptions` (`userId_createdAt_desc`, `status_createdAt`, `stagingId_unique`) and `rx_staging` (`expiresAt_ttl`) indexes. Re-run it on every deploy that adds an index (`ensureIndexes` is idempotent and matches by name). After H9's and D24's PRs, also drop the three superseded indexes by hand, once per database and **one `mongosh` command per index** (one `--eval` stops at its first error): the commands are in [deploy-to-production.md](dev/runbooks/deploy-to-production.md#3-database), step 3 (`orders.status_updatedAt`, `privacy_requests.userId_createdAt`, `audit_logs.at_desc`; `pnpm db:indexes --check` lists them as unregistered until they are gone) | idempotent finalise depends on `stagingId_unique`; the staging TTL cleans up abandoned slots | uploads |
| 27 | **Build command:** confirm the Vercel project runs `pnpm vercel-build` (the gate, then `next build`) with no dashboard override, and keep `check:rx-trace` (CI `build` job) a required check | a bypassed gate builds with `FILE_STORE=memory`; a lost trace ships uploads without pdf-lib | deploy |
| 28 | **Preview smoke (manual), after the first Preview deploy** (script in #268's PR body): upload a photo and a one-page PDF with `FILE_STORE=blob`, and an 8 MiB multi-page scan (times the PDF check, KR8 I1); View both; see only private `rx-staging/…` and `rx/…` keys in the Blob dashboard; confirm a public-access client upload into the private store is refused; confirm a second account's fetch of the file is 404 | e2e runs with memory files and direct uploads, so the Blob path and the store's privacy are only checked by hand | production deploy |
| 29 | **Safari / iOS and Android Chrome check** of the prescription file view (`/api/prescriptions/[id]/file`) for a photo and a PDF under the `sandbox` CSP | only Chromium and Firefox were checked | production deploy |
| 30 | **Approved 2026-12-19** (owner): every sentence in [owner/copy-approvals.md](owner/copy-approvals.md) as of that date; the 10-pack pick is "You can order up to 10 packs of <name>." (limits are reworded in the pricing build D2) | — | — |
| 31 | **O21 gate follow-ups:** (a) the Razorpay test-key smoke on a preview (one paid order, one cancel with refund, the webhook delivered then re-sent from the dashboard and answered `duplicate`) needs owner action 6 first; (b) delete the stray remote branches `feat/order-rules-b`, `feat/order-rules-b2`, `feat/payment-gateway-contract`, `-a` and `-b` (deleting remote branches needs the owner's OK); (c) approve the new order strings in [owner/copy-approvals.md](owner/copy-approvals.md) ("Replaced by a newer order", "Showing your 50 most recent orders"), and rule on the open ones (the review button, "Placed <date>" on unpaid orders, a "Pharmacist check" tag on a no-prescription order, a refund-blocked sentence); (d) decide whether order lines should show the salt composition (the order snapshot does not store it) | the gate's visual pass and review left these to the owner | launch |
| 32 | **Superseded 2026-12-19:** no ₹20 discount. Flat 30% off MRP (product page and checkout), an extra 10% off prepaid orders, free delivery, minimum sale 30 tablets (row 44). Build D2 made the switch (#545 and the PR after it) and set `POLICY_VERSION` 2026-12-20; the prepaid 10% is build D3 (shown only once online payments are on) | the terms are a contract; MRP is a Legal Metrology figure | launch |
| 33 | **Pending (owner, 2026-12-19: "leave for now"):** Schedule H or OTC for Imecal-XT, Qraft and the lubricant eye drops (Hyloage, Hyloage-PG, Sysnet Ultra); they stay Rx (`rxRequired: true`) until the owner confirms each pack | a wrong schedule blocks a legal sale or sells an Rx medicine without one | catalogue accuracy |
| 34 | **Decided 2026-12-19 (owner): no caption** on placeholder products | — | — |
| 35 | **Decided 2026-12-19 (controller, delegated):** the "Looking for another Aarvion medicine?" card stays out; header search and the footer's contact links cover it | — | — |
| 36 | **Decided 2026-12-19:** (a) inbox `aarvionpharmaceuticals@gmail.com` (set `ENQUIRY_INBOX` in Production); (b) keep 6 months (180 days, unchanged); (c) **the buyer gets an acknowledgement email** (built, D1: one a day per address, under the inbox cap). The mailbox keeps its copy of each enquiry until someone deletes it: clear ones older than 180 days; (d) copy approved; (e) operations visibility kept as built (owner: flexible) | — | launch |
| 37 | **Grant the first admin on each database** (local, each Preview, `aarvion_prod`): `pnpm -s staff grant --id <phone or email> --role admin --name "<name>"` against that database after `pnpm db:indexes` and `pnpm seed` (add `--confirm-production` on `aarvion_prod`; the person need not have an account yet), then they sign in with the OTP; grant pharmacists and operations staff the same way ([runbook](dev/runbooks/manage-staff.md)). Roles change only from the command line (ruling); the CLI refuses to demote or suspend the last active admin | nobody can open `/admin` until a role is granted | staff work on every database |
| 38 | **Done (2026-12-19, build D4):** no pharmacist is shown, and an admin decides prescriptions without a registration number; each decision records the name and role (and a number only if there is one) | — | — |
| 39 | **Real Safari check of the admin Rx viewer** on the first Preview (distinct from row 29's customer file route): open a photo and a multi-page PDF on `/admin/prescriptions/[id]` in Safari on a Mac and an iPhone; `curl -sI <preview>/admin-viewer/pdfjs/pdf.min.mjs` answers 200; `curl -sI <preview>/admin/x` shows exactly one `Content-Security-Policy` with a fresh nonce per call (H16 preview smoke) | CI runs the viewer in Chromium, Firefox and WebKit, not real Safari; two CSPs would stop the admin from loading | production deploy |
| 40 | **Done (2026-12-19, build D4):** one admin role with full access (owner), deciding prescriptions included; the opaque-origin sandboxed Rx viewer and command-line role changes stay as built | — | — |
| 41 | **Confirmed 2026-12-19** (owner): the courier-return and out-of-stock rules (full refunds, no deduction) and their copy. **Pending (owner):** register all 11 DLT templates (texts in [the runbook](dev/runbooks/register-sms-templates.md); `out_of_stock`, `returned_to_sender` and `on_hold` are new and `rx_rejected` is reworded) and add their ids to `MSG91_TEMPLATES`; an SMS without an id is skipped and the email still goes | — | launch |
| 42 | **Copy approved 2026-12-19. Done (build D4): a rejected prescription cancels the orders still waiting on it at once** (full refund if paid); revoking an approval still puts confirmed and packed orders on hold for 7 days. **Pending (owner):** Hindi and Roman-script terms for the claims list. At deploy: drop the old `audit_logs` index `at_desc` by hand once `pnpm db:indexes --check` lists it as unregistered | — | launch |

| 43 | **Pending (owner, 2026-12-19: "will do"):** choose the Atlas production tier (dedicated M10+ with Continuous Cloud Backup recommended; Flex keeps one snapshot a day, so the store's own hourly encrypted backup to Blob covers the gap: set `BACKUP_KEY` in Production and Preview, different values, and keep Production's in a password manager, [restore-from-backup.md](dev/runbooks/restore-from-backup.md)), set snapshot retention, run one restore drill into a scratch cluster (and the backup's drill after launch), and name who receives Atlas alerts and reads error logs; then the [H17 owner checklist](dev/runbooks/deploy-to-production.md#h17-owner-checklist) | the orders and prescriptions exist only in this database | launch |
| 44 | ~~Pricing, sale unit, prepaid discount, delivery~~ **Done 2026-12-19 (builds D2 and D3):** 30% off MRP, packs of at least 30 tablets, a further 10% off online orders, free delivery | — | — |
| 45 | ~~Banner provenance out of `public/`~~ **Done 2026-12-19 (build D5):** the banner and foil sidecars are in `assets/{banners,foil}/provenance/`, and a test fails if any JSON is under `public/` | — | — |
| 46 | **Show the courier AWB on the customer order page? (owner decision, fix PR C, V3 m11)** Today the AWB is in the shipped SMS and email only; the customer order page shows the courier and the tracking link (rulings: kept off the customer view) | a customer whose staff left the tracking link empty has no number to give the courier on the page | — |
| 47 | **Log retention against the DPDP Rules, 2025 (counsel, raised by the D1 review).** Sign-in, contact-change and data-download log rows, staff sign-ins included, go after 180 days, as the owner asked. Secondary sources, to be confirmed: rule 8(3) sets a one-year minimum for certain personal data, traffic data and logs, for the purposes in the Rules' Seventh Schedule, and commentary puts its start 18 months after notification, about 13 May 2027. With counsel, raise these periods before then (`ACCOUNT_AUDIT_TTL_SEC` and the other 180-day periods in `src/server/privacy/inventory.ts`) | a legal minimum; deleted rows do not come back | May 2027 |
| 48 | **Decided 2026-12-19 (owner): the owner's price list stands wherever 1mg differs, and the marketer stays Aarvion.** The MRP shown must still be the one printed on the pack shipped: correct it in the admin if a pack says otherwise. What was compared: (a) Nine MRPs where 1mg's Aarvion listing is lower than your list (yours / 1mg): Mucohelp 209 / 196, Qcerin-50 155 / 145, Sacuwin 50 281 / 263, Sacuwin 100 407 / 382, Sacuwin 200 290 / 272, Natesure Plus 298 / 290, Natesure Forte 320 / 300, Qdapa-10 191 / 173, Imecal-XT 415 / 389. Your list stays in force. Please confirm each is the MRP printed on the packs now being shipped; 1mg shows its figure as the struck-through MRP, which may come from an older print. (b) Bemptor-R40's manufacturer plot: 52 in our data, 79-80 on 1mg (Bemptor-180 and Sacuwin use 79-80). (c) Empamed, Febuneo-40, Repage-2, Irbepex-AM and Telmineo-CT are listed on 1mg under another marketer, Shilpex Pharmysis, with the same brand names. Please confirm which company's name is on the packs, because our product pages name Aarvion as the marketer | a wrong MRP or marketer on a product page is a Legal Metrology and pricing error | before launch |
| 49 | ~~Cash on delivery limit against the larger packs~~ **Decided 2026-12-19 (owner): keep ₹5,000** | — | — |
| 50 | ~~10 packs of one medicine per order~~ **Decided 2026-12-19 (owner): keep 10 packs of a medicine and 20 an order** | — | — |
| 51 | ~~Who checks the prescriptions?~~ **Confirmed 2026-12-19 (owner): a registered pharmacist approves the prescriptions**, so "a registered pharmacist checks every prescription" stays. The site does not enforce it for the admin account: give that login only to someone for whom it is true, or use a pharmacist account, which asks for the registration number | a promise to customers on a medicine | — |
| 52 | **Require the Firefox and Safari-engine check on GitHub? (owner)** `e2e-browsers` runs on every PR but branch protection does not list it, so a PR could be merged with it failing | it is the only automatic check in Safari's engine | — |
| 53 | **Backups keep deleted data up to 7 days (counsel).** The hourly database backup keeps each encrypted archive 7 days, so an erased account or a deleted record stays in a backup that long; the privacy policy says so (`BACKUP_RETENTION_DAYS` in `src/server/privacy/inventory.ts`). Ask counsel whether 7 days is acceptable under the DPDP Act, and whether Atlas's own snapshots need the same limit | an erasure is not complete until the backups expire | launch |
| 54 | **Stream the hourly backup before the database outgrows memory (developer).** Each run builds its archive in memory (fine at a few thousand orders: 70k documents gave a 1.3 MB archive). It logs `backup large` past 50 MB of raw data or a 10 MB archive; before that, change `runBackup` to stream into the Blob upload (header as a trailer or a second object) | a Vercel function has 2 GB and 120 s | when `backup large` first appears |
| 55 | **Sign in with Google (owner request, 2026-12-20): set up the Google client.** Follow [set-up-google-sign-in.md](dev/runbooks/set-up-google-sign-in.md): Google Cloud project, branding with `aarvionpharmaceuticals.com`, a Web client with redirect URI `https://aarvionpharmaceuticals.com/api/auth/google/callback`, then `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in Vercel Production (both or neither), after `pnpm db:indexes` and only once the Google pages PR has merged (the account page must show the connection). Server built in four stacked PRs (#564, #566, #567, #568); the button and pages follow the email-only sign-in. Copy for the staff audit labels awaits approval | customers can sign in without an email code | Google sign-in only, not launch |

## What is next

**Start here:** the store is live (see "Current state"), so a merge to `main` reaches customers: keep every
check green and run `pnpm smoke:prod https://aarvionpharmaceuticals.com` after a risky one. Not switched on
yet, both the owner's: online payment (Razorpay live keys, then `SITE_CONFIG.onlinePayments`) and SMS (DLT
and MSG91, [runbook](dev/runbooks/register-sms-templates.md)). The other owner items are the open rows
above, and the wording to approve is unticked in [owner/copy-approvals.md](owner/copy-approvals.md).

Every planned phase is built (see "Phases and ledgers"). H17, the first production deploy, was
done on 2026-12-20: the [H17 owner checklist](dev/runbooks/deploy-to-production.md#h17-owner-checklist)
and then [the runbook](dev/runbooks/deploy-to-production.md). After launch: the orphaned
product-photo cleanup job and D23 invoices (owner action 8). The table below is the history of
what each phase carried.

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
  are built, but need the owner's verified domain and keys (owner actions 2, 3 and 6; DLT only to
  turn SMS on, since `SMS_PROVIDER=none` launches with email alone); mocks are refused in production. Prescription uploads need the private Blob stores and
  `pnpm vercel-build` (owner actions 25–27).
- **The repository is public** (since 2026-11-19): keep secrets and personal data out of every file and commit.
- **`MONGODB_DB=aarvion_prod` is asserted by the production gate** (H4) at build and at boot
  when `VERCEL_ENV=production`; keep every mocks-enabled preview on a different database name.
- **Insert-only seed:** changes to existing products or categories in the JSON or code do not
  reach existing databases; the runbooks give the targeted updates.
- **Third-party lockout (F11):** someone who knows a phone or email can still lock that user out
  of login for 24 h, at the cost of two real OTP sends each (accepted risk). A timing difference
  between a mismatch and a missing challenge is also accepted.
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
- Older docs say "8 Win2Age products"; since 2026-12-19 the only `win2age` product is the inactive Bemptor-180, and nothing listed is `unbranded`.

## How to resume (for an agent, on any machine)

1. Read [AGENTS.md](../AGENTS.md), this page, [dev/README.md](dev/README.md) and the
   [project plan](plan/project-plan.md).
2. See what changed since "Current state" was written:
   `git fetch origin && git log --oneline origin/main` down to #580 (the last PR this page covers), `gh pr list --state open`, and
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
| Decisions and ledgers | [decisions/](decisions/): `rulings.md`, `stack.md`, `db.md`, `environments.md`, `repo.md`, and one ledger per finished phase (`phase-f-ledger.md`, `phase-ca-ledger.md`, `phase-ui-ledger.md`, `phase-kr-ledger.md`, `phase-o-ledger.md`, `phase-n-ledger.md`, `phase-d-ledger.md`, `phase-p-ledger.md`, `phase-h-ledger.md`) |
| Owner approvals | [owner/copy-approvals.md](owner/copy-approvals.md): customer copy awaiting approval |
| Design system | [DESIGN.md](../DESIGN.md), `.impeccable/design.json`, surface briefs in `.impeccable/surfaces/`, [design/direction-round-1.md](design/direction-round-1.md), review pages in [review/](review/) |
| Prototype | [design/prototype/](../design/prototype/) (generator in `design/prototype/src/`); published copy https://claude.ai/artifact/BCPDh3iJPP6asGvRz3xJkc |
| Seed data and images | `data/products.json`, `data/product-images.json`, `data/source/`, `assets/products/{original,cutout}/`, `public/products/` |
| Brand | the official logo in `public/brand/` (served, with a usage README); masters and source in `assets/brand/official/`; app icons in `src/app/`; generator `scripts/trace_logo.py` |
| Banners and foil | round-1 scenes `assets/banners/round1/`; store scenes and `PROVENANCE.md` in `assets/banners/store/`; composites in `design/prototype/assets/banners/`; served copies with sidecars in `public/banners/` and `public/foil/`; image generation ran in the owner's Figma file `dlvnZAbqR9Vbnk3Sg7Eixi` |
| Fonts | sources and licences in `assets/fonts/`; subsets in `src/fonts/` |
| Scripts | `scripts/merge-gate.sh` (the merge gate), `scripts/shoot.mjs` (screenshots), `scripts/trace_logo.py` (logo), `scripts/*.ts` (pr-size, images, seed, indexes, fonts), `scripts/*.py` (foil, cutouts, banners, flyer, Stage 0 docs) |
| CI | `.github/workflows/`, `.github/dependabot.yml`, runs and artifacts on GitHub Actions |
