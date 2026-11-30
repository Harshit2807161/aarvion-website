# Phase D (Admin) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give Aarvion's pharmacists, operations staff and admins a staff-only dashboard behind OTP sign-in with a 30-minute idle timeout. Pharmacists review prescriptions in a sandboxed pdf.js viewer and approve or reject them, and each decision moves the linked orders in the same transaction. Operations move orders through `applyTransition`, work the payment and refund queues Phase O left for staff, and record returns. Admins edit products, MRPs, photos and categories with the cached catalogue revalidated. Staff can inspect and resend dead notifications. Every staff action is audited. The plan has 24 tasks, each at most 400 changed lines.

**Architecture:**
- The rules stay pure: `src/server/admin/permissions.ts` (role → capability matrix) and `src/server/admin/rules.ts` (staff reason codes, the ship input that matches N's `NotifyVars`, the 48-hour return window, the MRP-change confirm threshold, the next allowed staff actions). Services sit beside them in `src/server/admin/*.ts`. Order writes go only through store functions (`orders/orders.ts` and the new `orders/staff-writes.ts`), and every staff move of an order is O's `applyTransition` with `by: "staff"` and a staff `actor`. N's hook inside `applyTransition` sends the customer messages, so D writes no notification code for transitions.
- A prescription decision is one MongoDB transaction: the conditional Rx write, its audit row, and `applyTransition` (with the caller's session) for every linked order. Approve confirms; reject or revoke holds. O2's Rx lock (`lockRev`) turns a concurrent confirm, pack or ship into a write conflict, so the driver retries one side and no order is left past `placed` on a rejected Rx without being held.
- Route handlers live under `src/app/api/admin/**`, are thin, and call `requireStaff(req, cap)`. Admin pages live in a separate route group `src/app/(admin)/admin/**`. They are static, `noindex` shells that load per-user data after hydration, and the store never imports them, so the store's first-load budgets stay unchanged.
- Prescription PDFs render with pdf.js inside an opaque-origin iframe (`sandbox="allow-scripts"`, never `allow-same-origin`) under its own strict CSP. The bytes come from the audited staff file route and are handed to the frame with `postMessage`. Images render in the parent page from a `blob:` URL.

**Tech Stack:** Next.js 16.4 route handlers and pages (Cache Components on), React 19.3, TypeScript 6.0 strict, `mongodb` 7.9 (transactions; `MongoMemoryReplSet` in int tests) + zod 4.6, sharp 0.35 (product photos), `pdfjs-dist` (new, pinned; admin viewer only), Vitest 5 (`unit`, `ui`, `int`), Playwright 1.65.

**Spec:**
- `docs/requirements.md` (the authority; there is no separate spec): §2 Users (Pharmacist, Operations, Admin), §3 ("Admin dashboard: Rx review queue, orders, products"), §4 (`/admin` staff only), §5.6 (statuses; invoice download), §6 Admin requirements (roles, OTP, 30-minute idle; dashboard counts; the prescription queue oldest first, file viewer next to the items, approve with doctor name, registration number, Rx date and valid-until, reject with a reason and a note; approval confirms and rejection holds and flags a refund; orders filtered by status, next allowed status only, courier, AWB and tracking URL, COD collected, cancel and refund; products: name, composition, pack, MRP with the live "MRP − ₹20" preview, active, therapy area, photos, the "needs photo swap" filter, adding the 20 missing products; the audit trail), §7 (Rx 6 months; returns: damaged, wrong or expired, reported within 48 h; invoice issuer open), §9 (security), §10 (pharmacist registration; DPDP).
- `docs/plan/project-plan.md`, Stage 5: phase row **D** ("shell and roles; Rx review API and UI; orders API and UI; products API and UI (MRP edit, image swap, 'needs photo swap' filter)"), the data model (`prescriptions` "review record with doctor and pharmacist registration numbers", `audit_logs`), the order state machine, Security and compliance, and Verification (the manual script: "admin approves Rx … ship with AWB → delivered; … Rx rejected → on hold → refund").
- `docs/handoff.md`, "What is next" row **D** (every carried obligation is placed below), owner action 8 (GST) and "Known issues" (no user status).
- `docs/decisions/rulings.md`: "Phase K+R plan (provisional)" (the review transitions, reason codes, `rx.view`, the **hard viewer requirement** in the PDF residual-risk ruling) and "KR8 finish-review carries"; "Phase O plan (provisional)" with its **O2, O9, O10, O12 and O13 review** rulings (`rev`, the Rx lock, store-only writes, typed events, `codCollectedAt`, blocked refunds and their reasons, `payment.mismatch` with its reasons, `payment.check_blocked`); "Phase N plan (provisional)" (dead rows kept for staff; masks).
- `docs/superpowers/plans/2026-11-28-phase-o-orders-payments.md` and `2026-11-28-phase-n-notifications.md`, "After this plan → D".
- `AGENTS.md` "Business invariants"; `docs/dev/architecture.md` (Principles; `src/app/` says admin goes in a sibling group; Orders and prescriptions; Caching: "Phase D's admin writes must call `revalidateCatalogue()`").
- The admin prototype: `design/prototype/admin/{index,prescriptions,orders,products,staff}.html`, `design/prototype/css/admin.css`, `design/prototype/js/admin.js` (copy, layout, the idle warning at 28 minutes, "Only a registered pharmacist can decide prescriptions.", "Roles are granted from the command line by an admin").
- Code at `main` 5071e06 (#328).

**Task ids.** This plan's tasks are D1–D24. O and N task numbers (O2, O9, N5, N9 …) are those plans' numbers.

## Global Constraints

Every Global Constraint of the Phase O plan applies: branching, Conventional Commits with **no `Co-Authored-By` trailer and no "Generated with" line**, the merge gate, the Definition of done, Time, Atomicity, Indexes, Inputs, Secrets, Mocks, Prices, Accessibility/CSS/hydration. The ones D tasks touch are restated:
- **≤ 400 changed lines per PR** (`pnpm pr-size origin/main`), Markdown included. Only `docs/superpowers/**`, `docs/decisions/**`, the lockfile, `data/**`, `public/**`, binaries and `// @generated shadcn` files are excluded. Over the cap, split at the seam the task names onto a fresh branch from `origin/main`. Never trim tests or meaningful docs to fit.
- **Definition of done:** tests first, then `pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:int && pnpm build`, then `pnpm db:up && MONGODB_DB=aarvion_e2e pnpm db:indexes && MONGODB_DB=aarvion_e2e pnpm seed && pnpm test:e2e`. Plus a `CHANGELOG.md` line under `## [Unreleased]` ending with the PR number, `docs/dev/**` updated (in `architecture.md` only your own files' bullets, collection rows and rate-limit keys), and a ruling in `docs/decisions/rulings.md` for any rule that changes.
- **Staff auth:** every `/api/admin/**` handler calls `requireStaff(req, cap)` (Task D2) before any read. Its first statement in a GET is `await connection()`. Mutations call `assertSameOrigin(req)` inside `withErrors` and `limitStaff(staff, "mutate", now)`. Responses use `jsonResponse` (`no-store`), and cookies are read from `req.headers`. Staff sessions get no refresh header (`sessionRefreshHeaders` returns none for staff).
- **Store-only writes:** `orders` is written only by `src/server/orders/orders.ts` and `src/server/orders/staff-writes.ts` (`order-writers.test.ts`), and every write `$inc`s `rev`. Staff status changes go only through `applyTransition`. Money leaves only through `executeRefund`. Prescriptions are written only through `applyRxReview`. Products and categories are written only through `src/server/catalogue/admin.ts`.
- **Audit:** every staff write appends its audit row **in the write's transaction** (actor `{ type: "user", userId, role }`). Prescription file reads (`rx.view`) and order detail reads (`order.view`) are audited before the response, fail closed. `meta` holds ids, codes, amounts and flags only.
- **Logs:** ids and error names only. Never log or audit a patient, doctor or customer name, an address, a phone, an email, a note, a registration number, an AWB, a URL, a file key or file bytes.
- **DPDP:** staff see a prescription file only through `GET /api/admin/prescriptions/[id]/file` (capability `rx.file`: pharmacist and admin), which is audited. Operations staff never get the Rx queue or files. Staff views of notifications show `toMasked` only.
- **Admin pages:** live under `src/app/(admin)/admin/**`. Each has `metadata.robots = { index: false, follow: false }`. `next.config.ts` sends `X-Robots-Tag: noindex, nofollow` on `/admin/:path*` and `/api/admin/:path*`, and production `robots.ts` disallows `/admin`. Pages are static shells, and data loads after hydration. Nothing under `src/app/(store)`, `src/app/(checkout)`, the root layout or a non-admin component imports `src/components/admin/**` (boundary test, Task D14). The product (169,900 B) and home (174,150 B) first-load ratchets do not move.
- **Client imports:** `src/components/admin/**` may import at runtime the pure `admin/permissions` and `admin/rules` (both join the allowlist in Task D1) plus the existing allowlist. Anything else from `src/server/**` is `import type`.
- **Catalogue writes** call `revalidateCatalogue()` (`src/lib/catalogue/revalidate.ts`) in the route after the service commits. `src/server/**` stays framework-free.
- **Copy:** use admin prototype strings verbatim. New staff-facing strings go in `src/components/admin/admin-copy.ts`, marked "awaiting owner approval". Customer-facing text is never changed by D.
- **Model split (owner, 2026-11-29):** Opus for D2, D4, D6, D8, D9 and D16 and their reviews; Sonnet for the rest.

Business values, used verbatim:
- **Roles:** `STAFF_ROLES = ["pharmacist", "operations", "admin"]`. Capabilities (`STAFF_CAPS`): `dashboard.read`, `rx.read`, `rx.file`, `rx.decide`, `orders.read`, `orders.act`, `queues.act`, `returns.act`, `notify.act`, `products.edit`, `staff.read`, `audit.read`. pharmacist: dashboard.read, rx.read, rx.file, rx.decide, orders.read. operations: dashboard.read, orders.read, orders.act, queues.act, returns.act, notify.act. admin: all twelve. `rx.decide` also needs `staff.pharmacistRegNo` to be set.
- **Sessions:** staff idle 30 minutes (`SESSION_POLICY.staff.idleMs = 1_800_000`), absolute 12 hours. The client warns at 28 minutes (`IDLE_WARN_MS = 1_680_000`) and signs out at 30.
- **Rate limits:** `admin:user:<id>` 300 mutations per hour; `rx-file:staff:<id>` 600 file reads per hour.
- **Rx:** reject reasons `unreadable | outdated | incomplete | patient_mismatch | not_prescription | other` and a note of at most 500 characters. Validity is 6 calendar months on the IST wall clock, end exclusive. Valid-until is entered as the last valid day.
- **Holds:** staff by hand: `STAFF_HOLD_REASONS = ["rx_query"]`; from the cascade: `rx_rejected` (pending → rejected) and `rx_revoked` (approved → rejected).
- **Staff cancel reasons:** `STAFF_CANCEL_REASONS = ["customer_request", "out_of_stock", "undeliverable", "prescription_not_approved", "payment_not_completed", "other"]`. The first three join `CANCEL_CODES`.
- **Ship:** courier `^[A-Za-z0-9 .&-]{1,30}$` after trim; AWB with whitespace removed `^[A-Za-z0-9-]{4,30}$`; tracking URL `https:` only, at most 500 characters, optional.
- **Returns:** `RETURN_REASONS = ["damaged", "wrong_item", "expired"]`; `RETURN_WINDOW_MS = 172_800_000` (48 h from the `delivered` history entry, inclusive).
- **Products:** MRP is integer paise, at least 2100 and at most 10,000,000. A change of more than 25% (`MRP_CONFIRM_RATIO = 0.25`, `|to − from| / from > 0.25`) needs `confirmLargeMrpChange: true`. "Needs photo swap" means `imageSource !== "aarvion"`. Photo upload: at most 4 MiB (`PRODUCT_PHOTO_MAX_BYTES = 4_194_304`), JPEG, PNG or WebP, at most 25 MP, re-encoded to WebP q85 with the longest side at most 1600 px.
- **Order numbers:** `^AAR-\d{4}-\d{5,}$`.

## Review Focus

1. **A pharmacist revokes or rejects an Rx while operations confirm, pack or ship an order on it at the same moment (the binding O2 carry).** Expected: never an order in `confirmed`, `packed` or `shipped` on a rejected Rx unless it was shipped before the rejection committed. Every `placed`, `confirmed` or `packed` order on that Rx ends `on_hold` with `rev` bumped and, if paid, `refund_pending`. Test: Task D4 (20 rounds of `decideRx(reject)` racing `actOnOrder(pack)` and `(ship)`, the invariant checked after each).
2. **A crafted PDF reaches the pharmacist's browser** (an `/OpenAction` JavaScript, a `/URI` link, a remote font, the `viewer-root-confusion.pdf` fixture). Expected: no script from the file runs, no request leaves the frame except to our own viewer assets, nothing navigates or opens a window, and the parent's cookies and DOM are out of reach. Test: Task D16 (Playwright: frame `sandbox` attribute exact, `document.cookie` throws in the frame, a network log with no request beyond `/admin-viewer/`, no popup, `isEvalSupported: false`).
3. **Two staff act on one order from stale screens, or double-click "Cancel and refund".** Expected: one transition, one refund, one audit row; the other gets 409 `stale` with the fresh order. Test: Task D6.
4. **Ship with an AWB typed with spaces, a courier with an apostrophe, or an `http:` tracking link.** Expected: the AWB is normalised and the ship commits with N's `shipped` message enqueued; a courier outside N's pattern or an `http:` link is a 400 before any write, never an aborted transaction. Test: Task D6.
5. **A staff session idles out, a staff member is suspended or demoted, or a customer-kind session of a promoted user calls an admin route.** Expected: 401 or 403 on every `/api/admin/**` route, no data, no audit row, and the UI shows the sign-in panel. Tests: Task D2 (routes) and Task D14 (idle warning and sign-out).

## Decisions taken in this plan (rulings; override any)

Each line is "Ruling: what — why — cost if wrong". Copied into `docs/decisions/rulings.md` ("Phase D plan (provisional)") in the docs PR that commits this plan. All are provisional and await the owner. Where one changes an earlier ruling, the later line wins.

**Shell, auth and roles**
- Ruling: admin pages live in the route group `src/app/(admin)/admin/**` with no store chrome. Each page is a static shell with `robots: { index: false, follow: false }`, and its data loads after hydration from `/api/admin/**`, where every handler calls `requireStaff` — a server-side gate would make every admin page dynamic under Cache Components, and the shells hold no data — cost if wrong: a non-staff visitor sees an empty admin frame with a sign-in panel.
- Ruling: besides page metadata, `next.config.ts` sends `X-Robots-Tag: noindex, nofollow` on `/admin/:path*` and `/api/admin/:path*`, and production `robots.ts` disallows `/admin` — belt and braces for a page that must never be indexed — cost: none.
- Ruling: nothing outside `src/app/(admin)` imports `src/components/admin/**`, enforced by a boundary test, so admin code never enters the store's first-load JS and the ratchets do not move — cost: none.
- Ruling: routes check capabilities, not roles (`ROLE_CAPS` in "Business values"). `rx.decide` also needs a pharmacist registration number on the staff profile, so an admin who is a registered pharmacist can decide and one who is not cannot — the prototype says "Only a registered pharmacist can decide prescriptions", and §2 gives Admin "everything above" — cost if wrong: one matrix entry.
- Ruling: operations staff never see the Rx queue or a prescription file. Their order detail shows only the Rx status — DPDP data minimisation; ops act on orders, not prescriptions — cost: an ops question about an Rx goes to a pharmacist.
- Ruling: staff roles are granted, changed and suspended only from the command line (`pnpm staff`, Task D3), and the Staff page is read-only — the prototype's staff page says so, and a web role editor would be the app's highest-value target — cost if wrong: the owner needs the runbook (or a developer) to add staff; a web editor is one later task.
- Ruling: the CLI refuses to demote or suspend the last active admin — cost: none.
- Ruling: `users.status` gains `"suspended"` (absent means active). `getAuth` treats a suspended user as signed out, and OTP verify answers 403 `account_suspended` only after a correct code and creates no session. Suspending revokes every session — this closes the "user status honoured by verify and getAuth" carry without an existence oracle; deletion stays with P1 — cost: one field.
- Ruling: a staff profile lives on the user as `staff: { displayName, pharmacistRegNo }`. Every Rx review copies `by` (the user id hex), `byName` and `pharmacistRegNo` into the Rx's review record — the project plan wants the pharmacist's registration on the review, and the record must stay true after a pharmacist leaves — cost: a duplicated string per review.
- Ruling: staff sign in through the existing OTP flow at `/login?next=/admin`; the session kind follows the role (no `Max-Age`, 30 minutes idle, 12 hours absolute) — cost: none.
- Ruling: the admin client warns at 28 minutes idle and signs out at 30 (prototype), calling `POST /api/auth/logout`. Admin pages never poll in the background and refresh only on a user action or on window focus, because any API call slides the server's idle window and a polling page would never idle out — cost: a list can be stale until the next focus or refresh.
- Ruling: staff mutations are limited to 300 an hour per staff user (`admin:user:<id>`) and staff file reads to 600 an hour (`rx-file:staff:<id>`); other reads are unlimited — cost: two numbers.

**Audit**
- Ruling: every staff write writes its audit row in its own transaction. The audited reads are `rx.view` (a prescription file) and `order.view` (an order detail, which shows the address and phone). List reads are not audited — §6 names prescription views, and an order detail shows personal data — cost: one row per detail opened.
- Ruling: `AuditAction` gains `staff.role`, `staff.status`, `staff.profile`, `rx.approve`, `rx.reject`, `order.view`, `order.cod_collected`, `return.open`, `return.decide`, `refund.retry`, `refund.resolved`, `payment.mismatch_resolved`, `payment.check_resolved`, `product.create`, `product.update`, `product.photos`, `category.update`, `notify.resend` — cost: none.
- Ruling: `audit_logs` gains the indexes `action_at` (`{ action: 1, at: -1 }`) and `target_at` (`{ "target.type": 1, "target.id": 1, at: -1 }`) for the queues, the order history panel and the audit page — cost: two indexes.

**Prescriptions**
- Ruling (the binding O2 carry): a decision and its order cascade are one transaction. It covers the conditional Rx write (`applyRxReview` with a session), `rx.approve` or `rx.reject`, then `applyTransition` with that session for each linked order. Approve confirms `placed` and `on_hold` orders. Reject or revoke holds `placed`, `confirmed` and `packed` orders (reason `rx_rejected` or `rx_revoked`), which bumps `rev` and flags a paid order's refund (`flag_refund`) — O2's `lockRev` makes a concurrent confirm, pack or ship a write conflict, so the driver retries one side and decides on committed state — cost if wrong: none.
- Ruling: orders the cascade cannot move are reported to the pharmacist, not forced: `pending_payment` (no edge; judged again at confirm), `shipped` or `delivered` (too late), or a confirm its guard refuses (`payment_required`, `rx_not_valid`). Each is listed with its reason in the decision's response and counted in the audit `meta` — cost: a shipped order on a revoked Rx needs a phone call.
- Ruling: approve requires `attested: true` ("I checked that this prescription covers every medicine in the linked orders and names the patient."), stored on the review — the admin prototype review asked for a required match attestation — cost: one checkbox.
- Ruling: there is no claim or lock when a pharmacist opens an Rx. A second decision gets 409 `already_reviewed` from the conditional write — cost: two pharmacists may read the same file once.
- Ruling (the binding K+R viewer requirement, interpreted): the PDF viewer is pdf.js in an iframe with `sandbox="allow-scripts"` and **never** `allow-same-origin`, so the frame has an opaque origin: no cookies, no access to the parent, and no credentialed same-origin requests. It loads `/admin-viewer/pdf.html` under its own CSP `default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; font-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`. The parent fetches the bytes through the audited staff route and transfers them with `postMessage`. pdf.js runs with `isEvalSupported: false`, `enableScripting: false`, `enableXfa: false` and no annotation layer, so no link is ever followed — the K+R ruling says "sandbox without allow-scripts and allow-same-origin", but pdf.js cannot run with no scripts, and the escape risk is the two together — cost if wrong: if the owner meant no scripts in the frame at all, the fallback is pdf.js in the parent page rendering to canvases with the same options, and this ruling is replaced.
- Ruling: inside the frame pdf.js runs its "fake worker" in-thread (the worker module is imported first), because an opaque-origin document cannot start a worker from our origin — cost: a 20-page scan renders somewhat slower.
- Ruling: `pdfjs-dist` is pinned to an exact version at or above 4.2.67 (the CVE-2024-4367 font-eval fix) that is at least 14 days old when the task starts. `scripts/copy-pdfjs.ts` (run by `predev`, `prebuild` and `vercel-build`) copies `legacy/build/pdf.min.mjs`, `pdf.worker.min.mjs` and `standard_fonts/` into the gitignored `public/admin-viewer/pdfjs/`, without `cmaps/`. A unit test pins the copied version to `package.json` — no vendored minified code in a public repo — cost: a PDF that needs a CJK cmap renders with substituted glyphs.
- Ruling: `/admin-viewer/:path*` is served with `Access-Control-Allow-Origin: *` and `Cross-Origin-Resource-Policy: cross-origin` (public library code, no credentials), so the opaque-origin frame can load its modules and fonts — cost: none; H's CSP work keeps this header set.
- Ruling: prescription images show in the parent page from a `blob:` URL of the audited bytes, zoomed with a CSS transform, because the WebP re-encode carries no active content — cost: none.
- Ruling: the staff file route mirrors the customer route (same headers, `HEAD` 405, one 404 for every miss) and audits `rx.view` with `meta: { via: "admin" }` before any byte, fail closed — cost: none.

**Orders**
- Ruling: every staff order action carries `expectedRev`. If it differs from the order as read, the answer is 409 `stale` with the fresh order — two staff on stale screens never both act — cost: one reload.
- Ruling: staff can hold by hand only with `rx_query`; `rx_rejected` and `rx_revoked` come from the cascade — N sends "on hold because we could not approve the prescription" for every hold, so a hold for any other reason would mislead the customer — cost: ops cannot park an order for an address or stock question; they call the customer and keep it confirmed.
- Ruling: staff cancel reasons are `STAFF_CANCEL_REASONS`, and `customer_request`, `out_of_stock` and `undeliverable` join `CANCEL_CODES`. A `refund` effect runs `executeRefund` after the commit, and the action's response shows its outcome — cost: one enum.
- Ruling: the ship input follows N's `NotifyVars` patterns exactly (Business values) — otherwise N9's enqueue would throw inside the ship transaction and abort it — cost: an AWB or courier with other characters is refused with a field error.
- Ruling: delivering a COD order asks "Cash collected?". Yes stores `codCollectedAt` with the deliver (O2's event field). No leaves it null, and the order stays in the "COD to collect" queue until "Mark COD collected" (`recordCodCollected`, audited `order.cod_collected`). `payment.status` stays `pending` (O2 review M1) — cost: none.
- Ruling: the order list filters by status on `status_updatedAt`, oldest change first. Queue filters (check blocked, refund blocked, refund pending, COD to collect, return open) add an unindexed predicate on that scan, and one new index `createdAt_desc` serves "today's orders" — cost: scans grow with volume; revisit at thousands of orders a day.
- Ruling: the customer name staff see is the order's address snapshot name, not the account — cost: none.

**Staff queues (carried from O)**
- Ruling: the mismatch queue is the set of `payment.mismatch` audit rows with no `payment.mismatch_resolved` row for the same `(order, payment)`. Staff refund such a payment by hand in the Razorpay dashboard, then resolve it. "Refunded in the dashboard" is accepted only when `fetchPayment` shows `amountRefundedPaise ≥ amountPaise`; "No refund needed" is admin only and needs a reason code (`duplicate_report | test_payment | other`) — D moves no money for a payment the order does not hold, and the gateway, not a staff claim, is the evidence — cost: a gateway outage delays a resolution.
- Ruling: a customer's duplicate second payment (mismatch reason `state`) goes through the same queue, never an automatic refund (O10 review I2) — cost: none.
- Ruling: a `payment.check_blocked` order offers two actions. "Check again" calls `fetchOrderPayments`: a captured payment goes to `capturePayment` with the new source `"staff"`, and if there is none, `checkBlocked` and `checkErrors` are cleared so the cron resumes. "Cancel unpaid" cancels by staff with `payment_not_completed`, and the cron's 24-hour sweep then watches the order. Both are audited `payment.check_resolved` — cost: one more `CaptureSource`.
- Ruling: a blocked refund whose reason is `rejected` or `payments_disabled` can be retried: clear `blocked`, then `executeRefund`, audited `refund.retry`. `already_refunded` and `amount_mismatch` cannot be retried. They close with "Mark refunded" only when `fetchPayment` shows `amountRefundedPaise` at least the captured amount, which records the gateway refund id (`^rfnd_[A-Za-z0-9_-]{1,60}$`), `payment.status: "refunded"`, `refund.resolved` and N's `refunded` message in one transaction — cost: an amount mismatch needs the dashboard refund before it can close.

**Returns**
- Ruling: in v1 returns are recorded by staff only: the customer calls or writes, and there is no customer return form. The reasons are `damaged | wrong_item | expired`. `reportedAt` (when the customer reported) must be at or after delivery, not in the future, and within 48 hours of the `delivered` history entry — §7's default, accepted by the owner — cost: a customer cannot start a return online.
- Ruling: a return covers the whole order and is refunded in full (O's full-refunds-only ruling). The order stays `delivered` with a `return` sub-document (`open → approved | rejected`), with no new status, so the state machine and N's triggers do not change — cost: partial returns (one damaged pack) need a later task.
- Ruling: an approved prepaid return sets `refund_pending` and goes through `executeRefund`. O's due-refund filter (`DUE_REFUND`, and the same `status: "cancelled"` predicate in `listRequestedRefunds` and `stampRefundPolled`) widens to "cancelled, or delivered with an approved return", so the cron finishes it like any other refund — cost: a change to O's money filter, done and reviewed on Opus.
- Ruling: an approved COD return is `settlement: "offline"`. It is recorded, no money moves through the system, and no bank or UPI detail is ever typed into the admin — cost: COD return refunds are tracked outside the app.

**Products**
- Ruling: product and category edits are admin only and optimistic (`expectedUpdatedAt`; 409 `stale`). An MRP edit sets `mrpSource: "admin"`. A change over 25% needs `confirmLargeMrpChange: true`, and the UI confirms a deactivation. The route calls `revalidateCatalogue()` after every committed write — the UI-plan and prototype-review carries — cost: none.
- Ruling: uploaded product photos are re-encoded by sharp (first frame only, EXIF rotation applied, metadata dropped, at most 25 MP in, longest side at most 1600, WebP q85) and content-hashed. They are stored in the existing `FileStore` under `products/<slug>/<sha8>.webp` (a cutout as `cutout-<sha8>.webp`) and served publicly by `GET /media/products/[slug]/[file]` with `Cache-Control: public, max-age=31536000, immutable`. `ProductImage.src` also accepts `^/media/products/[a-z0-9-]+/(cutout-)?[0-9a-f]{8}\.webp$` — no second Blob store and no `remotePatterns`, and hashed URLs keep the CDN's forever-cache correct — cost if wrong: an uncached image costs one function call until the CDN has it.
- Ruling: a photo upload is one request body of at most 4 MiB, under Vercel's 4.5 MB limit — cost: a very large source photo is shrunk before upload.
- Ruling: a photo swap replaces the gallery and sets `imageSource`. Without a newly uploaded cutout, `cutout` becomes null and the pocket falls back to the first photo (`pocketImage`), since cutouts are made by a Python script today — cost: the bento tile shows the square photo until a cutout is uploaded.
- Ruling: product photo files are never deleted, because order lines snapshot their image — cost: storage only.
- Ruling: "needs photo swap" is `imageSource !== "aarvion"` (Win2Age, unbranded and placeholder) — cost: none.
- Ruling: adding a product (§6, the 20 missing products) is in scope. Photos upload first to `products/<new slug>/`, then the product is created inactive, and switching it on is an ordinary edit — cost: one task.
- Ruling: category display names and status (`live | coming_soon | hidden`) are editable; slugs are not — the handoff's D carry — cost: none.

**Notifications (carried from N)**
- Ruling: staff see a message's type, channel, status, `toMasked`, attempts, `lastError` and dates, never its destination in clear. "Resend" copies a `dead` row into a new `pending` row keyed `<dedupeKey>:r<n>`. An SMS that died `outcome_unknown` is resent only with the confirmation "I checked that the customer did not get this SMS." `skipped` rows are not resendable — N's "After this plan → D", extended to SMS behind a confirmation — cost: a careless confirmation can duplicate one SMS.

**Invoices**
- Ruling: invoices and GST are the last build task (D23) and do not start until owner action 8 is answered: who issues the invoice, the GSTIN, each product's HSN code and GST rate, and the invoice number series. If a dispensing partner issues invoices, D23 is dropped — cost: delivered orders have no invoice until then (§5.6 stays open).

**Process**
- Ruling: D's new order writes go in `src/server/orders/staff-writes.ts`, which joins the `order-writers.test.ts` allowlist, and every write there `$inc`s `rev` — the O2 ruling allows a reviewed writer, and `orders.ts` is already near 1,000 lines — cost: one allowlist entry.
- Ruling: tasks D4, D6, D8 and D9 change money or medical state and run on Opus; D2 (auth) and D16 (the viewer) do too. Everything else runs on Sonnet (the owner's model split) — cost: none.

## File Structure

```
src/server/admin/        permissions.ts rules.ts (pure, client-safe) guard.ts (requireStaff, limitStaff)
                         staff.ts (profile, roles, status) rx-review.ts (decideRx) rx-queue.ts
                         orders.ts (actOnOrder, staff views, dashboard) queues.ts (mismatch, check, refunds)
                         returns.ts audit-view.ts
src/server/orders/       staff-writes.ts (new writer) orders.ts (CANCEL_CODES, DUE_REFUND, return field, reads)
                         payment.ts (CaptureSource "staff")
src/server/prescriptions/ review.ts (review record fields) prescriptions.ts (applyRxReview session)
src/server/auth/         users.ts (status, staff profile) guards.ts (suspended) login.ts (suspended)
src/server/catalogue/    admin.ts (product and category writes) photos.ts (sharp pipeline) schema.ts (src regex)
src/server/providers/    file-keys.ts (products/ keys)
src/server/notifications/ outbox.ts (+ staff list, requeue; N5's module)
src/server/audit.ts      (+ actions, indexes)
src/app/api/admin/       me dashboard prescriptions/** orders/** queues/** returns/** products/** categories/**
                         notifications/** staff audit
src/app/media/products/[slug]/[file]/route.ts
src/app/(admin)/         layout.tsx admin/{page,prescriptions,prescriptions/[id],orders,orders/[number],queues,
                         products,staff,audit}/page.tsx
src/components/admin/    admin-copy.ts admin-api.ts admin-shell.tsx admin-gate.tsx idle-timer.ts
                         rx-viewer.tsx and the page components named per task
public/admin-viewer/     pdf.html viewer.mjs viewer.css (committed) pdfjs/ (gitignored, copied)
scripts/                 staff.ts copy-pdfjs.ts
src/styles/              admin.css (ported from design/prototype/css/admin.css, section by section)
tests/helpers/           staff.ts (seedStaff, staffCookie)
e2e/                     admin.spec.ts admin-viewer.spec.ts
```

No new collection until D23 (`invoices`). `orders` gains `return`; `users` gains `status` and `staff`; `prescriptions.review` gains `byName`, `pharmacistRegNo` and `attested`; `notifications` gains `resentAs` and `resends`.

**Interfaces relied on from Phase O** (on `main` at 5071e06; if a name changes, the D task adapts and records it in its PR):
- `src/server/orders/orders.ts`: `OrderDoc` (`_id`, `number`, `userId`, `status`, `lines`, `totals.payablePaise`, `address`, `rxRequired`, `rxId`, `payment.{method, status, paymentId, gatewayOrderId, codCollectedAt, refund: { id, claimUntil, requestedAt, processedAt, blocked?, polledAt? } | null, checkBlocked?, checkErrors?}`, `shipment`, `statusHistory`, `createdAt`, `updatedAt`, `rev`); `ORDERS_COLLECTION`; indexes `status_updatedAt`, `rxId_status`, `number_unique`; `applyTransition(i: { order; event: OrderStoreEvent; by: Actor; actor: AuditEntry["actor"]; now; session? }): Promise<ApplyTransitionResult>` (with `session`: throws unless `inTransaction()`, results provisional until the caller commits); `OrderStoreEvent` (`confirm`, `hold { reason ≤ 500 }`, `pack`, `ship { awb ≤ 64, courier ≤ 64, trackingUrl? https }`, `deliver { codCollectedAt? }` (COD only), `cancel { reason: CANCEL_CODES, note? }`); `CANCEL_CODES`; `RefundBlock = "amount_mismatch" | "already_refunded" | "rejected" | "payments_disabled"`; `DUE_REFUND`, `listRequestedRefunds`, `stampRefundPolled`; `getRxSnapshot`.
- `src/server/orders/status.ts`: `ORDER_EDGES`, `OrderStatus`, `TransitionErrorCode`, `Actor`.
- `src/server/orders/refunds.ts`: `executeRefund(orderId: ObjectId, now: Date): Promise<RefundOutcome>` with `RefundOutcome = "requested" | "processed" | "not_due" | "busy" | "failed" | "blocked" | "refund_unconfirmed"`.
- `src/server/orders/payment.ts`: `capturePayment(i: { order; paymentId; source: CaptureSource; now }): Promise<CaptureOutcome>`; the `payment.mismatch` row: `meta { source, reason: "order" | "amount" | "refunded" | "state", paymentId, amountPaise, expectedPaise }`, `dedupeKey payment.mismatch:<orderId>:<paymentId>`.
- `src/server/orders/view.ts`: `itemsLabel(lines)`. `src/server/orders/rules.ts`: `OrderLine`.
- `getDeps().payments`: `fetchPayment(id): Promise<GatewayPayment>` (`amountPaise`, `amountRefundedPaise`, `status`), `fetchOrderPayments(gatewayOrderId)`; `GatewayError` codes `unavailable | not_found | rejected | payments_disabled | auth`.
- `src/server/db/transaction.ts`: `withTransaction(fn)`. `src/server/audit.ts`: `appendAudit(entry, { session? })` (a `dedupeKey` row outside a transaction only).
- `payment.check_blocked` rows (meta: errors, code) and `order.checkBlocked`, written by `recordPaymentCheckError`.

**Interfaces relied on from Phase N** (from the N plan; none is on `main` yet):
- N9: `applyTransition` enqueues the customer message inside its transaction, so D's transitions need no notification code. `enqueueRefunded(i: { order: OrderDoc; now: Date; session: ClientSession }): Promise<void>` (`src/server/notifications/enqueue.ts`). Until N9 merges, D8's "mark refunded" omits it and records a carry to N9.
- N1: `NotifyVars` patterns (courier, AWB, https tracking URL), which D's ship input copies (D1 pins the equality with a test once N1 is on `main`).
- N5: `NOTIFICATIONS_COLLECTION = "notifications"`, `NotificationDoc` (`dedupeKey`, `type`, `channel`, `userId`, `orderId`, `vars`, `status`, `attempts`, `nextAttemptAt`, `leaseUntil`, `lastError`, `toMasked`, `createdAt`, `sentAt`, `expiresAt`), index `orderId_createdAt`, `listForOrder(orderId)`.
- N6: the sender claims `pending` rows with `nextAttemptAt ≤ now`, so a requeued row is sent by the next cron run.

**Order and parallelism** (each arrow means "merged before"):
- **Wave 1, now, pure or server-only, in parallel with the rest of O and with N:** **D1** (pure rules) → **D2** (guard, status, profile, audit) → **D3** (staff CLI). D2 → **D4** (Rx decision cascade, Opus) → **D5** (Rx queue and staff Rx routes). D2 → **D6** (staff order actions, Opus) → **D7** (order reads, dashboard, order routes). D6 → **D8** (payment and refund queues) and **D9** (returns). D2 → **D10** (product and category edits) → **D11** (photos) → **D12** (add a product). D2 + N5 + N6 → **D13** (dead letters).
- **Wave 2, UI:** D2 → **D14** (shell) → **D15** (dashboard, needs D7). **D16** (viewer, needs D5) → **D17** (Rx pages). D7 → **D18** (orders pages). D8 + D9 → **D19** (queue pages). D10–D12 → **D20** (products pages). D3 + D13 → **D21** (staff, audit, notifications pages).
- D15–D21 → **D22** (e2e). **D23** (invoices) waits for owner action 8. **D24** (finish-review gate) runs last.
- Hotspots (merge serially, and merge `origin/main` before the last push): `src/server/audit.ts` (D2, then any task adding an action, plus N5 and N8); `src/server/orders/orders.ts` (D1, D4, D9; also N9); `src/server/auth/*` (D2, D3); `next.config.ts` (D11, D14, D16); `src/app/globals.css` (D14 to D21); CHANGELOG and `architecture.md` (all).

---

### Task D1: Staff rules and permissions (PR `feat/admin-rules`)

**Files:**
- Create: `src/server/admin/permissions.ts`, `permissions.test.ts`, `src/server/admin/rules.ts`, `rules.test.ts`.
- Modify: `src/server/orders/orders.ts` (`CANCEL_CODES` gains the three staff codes), `src/components/server-imports.test.ts` (allow `admin/permissions` and `admin/rules`), `docs/dev/architecture.md` (an `admin/` row), `CHANGELOG.md`.

**Interfaces:**
- Consumes: type `StaffRole`, `Role` (`auth/roles.ts`); `ORDER_EDGES`, type `OrderStatus` (`orders/status.ts`); `istMidnight`, `istDay` (`prescriptions/validity.ts`); `MIN_MRP_PAISE` (`catalogue/pricing.ts`).
- Produces (`permissions.ts`, runtime imports none):
  - `STAFF_CAPS` (Business values) as a `const` tuple; `type StaffCap`; `ROLE_CAPS: Readonly<Record<StaffRole, readonly StaffCap[]>>`.
  - `can(user: { role: Role; staff?: { pharmacistRegNo: string | null } }, cap: StaffCap): boolean`: false for `customer`; `rx.decide` also needs a non-empty `pharmacistRegNo`.
- Produces (`rules.ts`, runtime imports only zod, `orders/status` and `prescriptions/validity`):
  - `STAFF_HOLD_REASONS = ["rx_query"] as const`; `RX_HOLD_REASON = { rejected: "rx_rejected", revoked: "rx_revoked" } as const`.
  - `STAFF_CANCEL_CODES = ["customer_request", "out_of_stock", "undeliverable"] as const`; `STAFF_CANCEL_REASONS = [...STAFF_CANCEL_CODES, "prescription_not_approved", "payment_not_completed", "other"] as const`.
  - `ShipInput = z.strictObject({ courier: z.string().trim().regex(/^[A-Za-z0-9 .&-]{1,30}$/), awb: z.string().transform(s => s.replace(/\s+/g, "")).pipe(z.string().regex(/^[A-Za-z0-9-]{4,30}$/)), trackingUrl: z.url({ protocol: /^https$/ }).max(500).optional() })`.
  - `RETURN_REASONS = ["damaged", "wrong_item", "expired"] as const`; `RETURN_WINDOW_MS = 172_800_000`; `returnWindow(i: { deliveredAt: Date; reportedAt: Date; now: Date }): "ok" | "reported_in_future" | "reported_before_delivery" | "window_closed"`.
  - `MRP_CONFIRM_RATIO = 0.25`; `MAX_MRP_PAISE = 10_000_000`; `mrpNeedsConfirm(fromPaise: number, toPaise: number): boolean`.
  - `type StaffAction = "confirm" | "hold" | "pack" | "ship" | "deliver" | "cancel" | "cod_collected"`; `staffActions(o: { status: OrderStatus; method: "cod" | "prepaid"; codCollectedAt: Date | null }): StaffAction[]` (the edges out of `status` mapped to their events, plus `cod_collected` for a delivered COD order with no `codCollectedAt`). It does not judge guards; `applyTransition` does.
  - `istDayRange(now: Date): { start: Date; end: Date }` (the IST calendar day containing `now`).
  - `objectIdHex = z.string().regex(/^[0-9a-f]{24}$/)` (ids from a URL or body).

- [ ] **Step 1: Write the failing tests**
  - `permissions.test.ts`: `can({ role: "operations" }, "rx.file") === false`; `can({ role: "pharmacist", staff: { pharmacistRegNo: null } }, "rx.decide") === false`; with `"DMC-12345"` → true; `can({ role: "admin", staff: { pharmacistRegNo: null } }, "rx.decide") === false` and `"products.edit"` → true; `can({ role: "customer" }, "dashboard.read") === false`; every cap in `ROLE_CAPS.admin` equals `STAFF_CAPS`.
  - `rules.test.ts`: `ShipInput.parse({ courier: "Blue Dart", awb: "7743 2209 187" }).awb === "77432209187"`; a courier `"O'Neil"` or `"Blue\nDart"` fails; an `http://` tracking URL fails; a 31-character courier fails.
  - `returnWindow`: delivered `2026-11-28T10:00:00Z`, reported `2026-11-30T10:00:00Z` → `ok` (exactly 48 h); `…10:00:00.001Z` → `window_closed`; reported before delivery → `reported_before_delivery`; reported after `now` → `reported_in_future`.
  - `mrpNeedsConfirm(40000, 50000) === false` (exactly 25%); `(40000, 50001) === true`; `(40000, 29999) === true`.
  - `staffActions`: `placed` → `["confirm", "hold", "cancel"]`; `packed` → `["ship", "hold"]`; delivered COD with null `codCollectedAt` → `["cod_collected"]`; delivered prepaid → `[]`; `cancelled` → `[]`.
  - `istDayRange(new Date("2026-11-30T19:00:00Z"))` → start `2026-11-30T18:30:00Z`, end `2026-12-01T18:30:00Z`.
  - `server-imports.test.ts`: a component importing `@/server/admin/rules` passes; `@/server/admin/guard` fails.
  - Once N1 is on `main`, `rules.test.ts` also checks that every courier and AWB that `ShipInput` accepts passes N1's `NotifyVars` (a table of 10 values). Until then, the test is added by whichever of D1 or N1 merges second.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/server/admin src/components/server-imports.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** both modules, and append `STAFF_CANCEL_CODES` to `CANCEL_CODES`.
- [ ] **Step 4: Run** it (expected: PASS), `pnpm exec vitest run --project unit src/server/orders`, then the full local check.
- [ ] **Step 5: Commit** `feat(admin): add staff permissions and the staff order rules`.

### Task D2: Staff guard, user status, staff profile and audit actions (PR `feat/admin-guard`, Opus)

**Depends on:** D1.

**Files:**
- Create: `src/server/admin/guard.ts`, `src/app/api/admin/me/route.ts`, `tests/helpers/staff.ts`, `tests/int/admin-guard.test.ts`.
- Modify: `src/server/auth/users.ts` (`UserDoc.status?`, `UserDoc.staff?`, `setUserStatus`), `src/server/auth/guards.ts` (suspended → unauthenticated), `src/server/auth/login.ts` (suspended → 403 after a correct code), `tests/int/auth-otp-verify.test.ts`, `src/server/audit.ts` (+ `audit.test.ts`: actions and indexes), `docs/dev/architecture.md` (guard row, rate-limit keys, the two indexes), `AGENTS.md` (the OTP verify order gains the suspended step; "Staff routes call `requireStaff`"), `CHANGELOG.md`.

**Interfaces:**
- Consumes: D1 `can`, `StaffCap`; `requireUser`, `AuthContext`; `hitRateLimit`; `revokeUserSessions`.
- Produces:
  - `UserDoc.status?: "active" | "suspended"`; `UserDoc.staff?: { displayName: string; pharmacistRegNo: string | null }`; `setUserStatus(userId, status, now): Promise<boolean>` (a suspension revokes every session).
  - `getAuth` returns null when `user.status === "suspended"`. `verifyOtpAndLogin` returns `{ ok: false, error: "account_suspended" }` after the code check and before `findOrCreateUserByIdentifier`. The code is consumed and no session is created. The route maps it to 403.
  - `type StaffContext = AuthContext & { role: StaffRole; actor: Extract<AuditEntry["actor"], { type: "user" }>; displayName: string }`.
  - `requireStaff(req: Request, cap: StaffCap): Promise<StaffContext>`: `requireUser` (401 `unauthenticated`), then a staff-kind session, a staff role and `can(user, cap)`, else 403 `forbidden`.
  - `limitStaff(staff: StaffContext, kind: "mutate" | "file", now: Date): Promise<void>` (`admin:user:<id>` 300 per hour; `rx-file:staff:<id>` 600 per hour; 429 `rate_limited` with `Retry-After`).
  - `AUDIT_ACTIONS`: the runtime `const` tuple that now defines `AuditAction`, extended with the 18 actions in the rulings. `audit_logs` gains the indexes `action_at` and `target_at`.
  - `GET /api/admin/me` (cap `dashboard.read`) → 200 `{ id, displayName, role, caps: StaffCap[], idleMs: 1_800_000 }` | 401 | 403.
  - `tests/helpers/staff.ts`: `seedStaff(role: StaffRole, opts?: { regNo?: string | null; status?: "suspended" }): Promise<{ user: UserDoc; cookie: string }>` (inserts the user and creates a staff session).

- [ ] **Step 1: Write the failing tests** (`tests/int/admin-guard.test.ts`)
  - `GET /api/admin/me` as pharmacist → 200 with `caps` excluding `orders.act`; as admin → all 12; no cookie → 401; a customer → 403.
  - **Review Focus 5:** a pharmacist session 31 minutes idle (clock) → 401; a user promoted from customer whose old customer-kind session is still live → 403; a staff user suspended with `setUserStatus` → their cookie gets 401 and `sessions` holds none for them; a role changed with `setUserRole` → 401 on the old cookie; none of these writes an audit row.
  - The 301st mutation in an hour (`limitStaff`) → 429 with `Retry-After`.
  - `auth-otp-verify.test.ts`: a suspended user's correct code → 403 `account_suspended` and no `Set-Cookie`; their wrong code → the usual 400 `invalid_code` (no oracle).
  - `audit.test.ts`: `ensureIndexes` creates `action_at` and `target_at`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-guard.test.ts tests/int/auth-otp-verify.test.ts && pnpm exec vitest run --project unit src/server/audit.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), `pnpm exec vitest run --project unit src/server/route-config.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(auth): honour a suspended user status at sign-in and per request`, then `feat(admin): add the staff guard, profile and audit actions`.

  Split seam if over 400 lines: the user status (users, guards, login and its test) in a first PR.

### Task D3: Staff service and the `pnpm staff` command (PR `feat/admin-staff-cli`)

**Depends on:** D2.

**Files:**
- Create: `src/server/admin/staff.ts`, `scripts/staff.ts`, `tests/int/admin-staff.test.ts`, `docs/dev/runbooks/manage-staff.md`.
- Modify: `package.json` (`"staff": "tsx --env-file-if-exists=.env.local scripts/staff.ts"`), `docs/dev/README.md` (command row), `AGENTS.md` (Commands table), `CHANGELOG.md`.

**Interfaces:**
- Consumes: D2 `setUserStatus`, `StaffContext`; `setUserRole`, `findUserByIdentifier`, `parseIdentifier` (`auth/identifier.ts`); `appendAudit`, `withTransaction`.
- Produces:
  - `StaffProfileInput = z.strictObject({ displayName: PersonName, pharmacistRegNo: z.string().trim().regex(/^[A-Za-z0-9./ -]{3,32}$/).nullable() })`.
  - `grantStaff(i: { identifier: string; role: StaffRole | "customer"; profile?: StaffProfileInput; now: Date }): Promise<{ ok: true; userId: string; created: boolean } | { ok: false; error: "bad_identifier" | "last_admin" }>`. It upserts the user by identifier without setting any `*VerifiedAt` (`$setOnInsert: { role: "customer", createdAt }`), then `setUserRole` (which revokes sessions), writes the profile, and appends `staff.role` (`meta { from, to, via: "cli" }`, actor `system`).
  - `suspendStaff(i: { identifier; suspend: boolean; now }): Promise<{ ok: true } | { ok: false; error: "not_found" | "last_admin" }>` → `staff.status`.
  - `setStaffProfile(i: { identifier; profile; now })` → `staff.profile` (`meta { regNoSet: boolean }`).
  - `listStaff(): Promise<StaffRow[]>` with `StaffRow = { id; displayName; role; pharmacistRegNo; status; lastLoginAt }` (no phone or email; the page masks them if ever shown).
  - CLI: `pnpm staff grant --id <email|+91…> --role pharmacist --name "<name>" [--reg-no <no>]`, `pnpm staff suspend --id …`, `pnpm staff reinstate --id …`, `pnpm staff profile --id … --name … [--reg-no …|--no-reg-no]`, `pnpm staff list`. It prints ids and roles only and exits 1 with the error code.

- [ ] **Step 1: Write the failing tests** (`tests/int/admin-staff.test.ts`)
  - `grantStaff` for an unknown email → created, role set, no `emailVerifiedAt`, one `staff.role` row; the user's later OTP verify signs in as that user with a staff session.
  - Demoting or suspending the only admin → `last_admin`; with two admins → ok.
  - A role change revokes the target's sessions.
  - `listStaff` returns no `phone` or `email` keys.
  - The CLI (through `tests/helpers/run-script.ts`): `grant` then `list` prints the role; stdout never contains the email.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-staff.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, and write the runbook (first admin bootstrap on each Vercel database, granting a pharmacist with a registration number, suspending a leaver).
- [ ] **Step 4: Run** it (expected: PASS), then the full local check.
- [ ] **Step 5: Commit** `feat(admin): manage staff roles and status from the command line`.

### Task D4: Prescription decision with the order cascade (PR `feat/admin-rx-decision`, Opus)

**Depends on:** D2.

**Files:**
- Create: `src/server/admin/rx-review.ts`, `tests/int/admin-rx-decision.test.ts`.
- Modify: `src/server/prescriptions/review.ts` (+ `review.test.ts`: the review record gains `byName`, `pharmacistRegNo`, `attested`), `src/server/prescriptions/prescriptions.ts` (`applyRxReview(id, from, set, now, session?)`), `src/server/orders/orders.ts` (`listOrdersForRx`), `docs/dev/architecture.md` ("Orders and prescriptions": the cascade), `AGENTS.md` (Prescriptions invariant: "a decision moves its linked orders in the same transaction"), `CHANGELOG.md`.

**Interfaces:**
- Consumes: R1 `reviewRx`, `RxApproveInput`, `RxRejectInput`; O `applyTransition`, `withTransaction`; D1 `RX_HOLD_REASON`; D2 `StaffContext`.
- Produces:
  - `reviewRx(rx, action, ctx: { at: Date; by: string; byName: string; pharmacistRegNo: string; attested?: true })`. An approved review also stores `byName`, `pharmacistRegNo` and `attested: true`, and a rejected one stores `byName` and `pharmacistRegNo`. Approving without `attested` is `{ ok: false, error: "attestation_required" }` (a new `RxReviewError`).
  - `listOrdersForRx(rxId: ObjectId, statuses: readonly OrderStatus[], session: ClientSession): Promise<OrderDoc[]>` (on `rxId_status`).
  - `RxDecisionBody = z.discriminatedUnion("decision", [RxApproveInput.extend({ decision: z.literal("approve"), attested: z.literal(true) }), RxRejectInput.extend({ decision: z.literal("reject") })])`.
  - `type CascadeReport = { moved: { number: string; to: OrderStatus }[]; untouched: { number: string; status: OrderStatus; why: TransitionErrorCode | "no_edge" }[] }`.
  - `decideRx(i: { rxId: ObjectId; body: RxDecisionBody; staff: StaffContext; now: Date }): Promise<{ ok: true; status: "approved" | "rejected"; revoked: boolean; cascade: CascadeReport } | { ok: false; error: RxReviewError | "not_found" | "already_reviewed" | "pharmacist_reg_required" }>`. Inside one `withTransaction`:
    1. read the Rx with the session (missing → `not_found`);
    2. `reviewRx` (refusal → that error; no regNo → `pharmacist_reg_required`);
    3. `applyRxReview(…, session)` false → throw to abort → `already_reviewed`;
    4. `appendAudit(rx.approve | rx.reject, meta { revoked, reason?, moved, untouched })` in the session, written last so the counts are known;
    5. approve: `listOrdersForRx(rxId, ["placed", "on_hold"])` → `applyTransition({ event: { type: "confirm" }, by: "staff", actor: staff.actor, session })` each; reject: `["placed", "confirmed", "packed"]` → `hold` with `RX_HOLD_REASON.rejected` or `.revoked`; the other statuses are read for the report (`pending_payment`, `shipped`, `delivered` → `no_edge`); a refusal goes to `untouched` with its code.
    The function never catches a write conflict: the driver retries the whole transaction.

- [ ] **Step 1: Write the failing tests** (`tests/int/admin-rx-decision.test.ts`, `seedRx`, `seedOrder`, `seedStaff`)
  - Approve a pending Rx with two orders, one COD `placed` and one prepaid paid `on_hold` with `refund_pending` → both `confirmed`, the second back to `paid` (`unflag_refund`); `review.pharmacistRegNo` equals the profile's; one `rx.approve` row with `meta.moved 2`; two `order.status` rows with the staff actor.
  - **Binding O2 carry:** an approved Rx with a prepaid paid `confirmed` order A and a COD `packed` order B. Revoke → both `on_hold`, each `rev` + 1, A's `payment.status "refund_pending"`, history reason `rx_revoked`, `review.revoked true`; a `shipped` order C on the same Rx → `untouched` with `no_edge`.
  - **Review Focus 1:** in 20 rounds, a fresh approved Rx with a `confirmed` order, `Promise.all([decideRx(reject), applyTransition(pack)])`. After each round the order is either `on_hold` (with `rx_rejected` or `rx_revoked` in its history) or `packed` and then held by the cascade, never `packed` or `confirmed` with a rejected Rx. The same race against `ship` from `packed` allows `shipped` only when the ship committed first (the Rx was approved at its `lockRev`).
  - Two parallel approvals → one ok, one `already_reviewed`; one `rx.approve` row.
  - An approve with `rxDate` in the future → `rx_date_in_future` and nothing written (the Rx is still `pending`, no order moved).
  - An audit insert that throws (spy) → the Rx stays `pending` and no order moves.
  - A console spy sees no patient name, doctor name or registration number.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-rx-decision.test.ts && pnpm exec vitest run --project unit src/server/prescriptions`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), `pnpm exec vitest run --project int tests/int/order-store.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(rx): record the pharmacist on each review`, then `feat(admin): decide a prescription and move its orders in one transaction`.

  Split seam if over 400 lines: the `review.ts`/`applyRxReview` change in a first PR.

### Task D5: Rx queue and the staff prescription routes (PR `feat/admin-rx-routes`)

**Depends on:** D4.

**Files:**
- Create: `src/server/admin/rx-queue.ts`, `src/app/api/admin/prescriptions/route.ts`, `[id]/route.ts`, `[id]/decision/route.ts`, `[id]/file/route.ts`, `tests/int/admin-rx-routes.test.ts`.
- Modify: `docs/dev/architecture.md` (route bullets), `CHANGELOG.md`.

**Interfaces:**
- Consumes: D4 `decideRx`, `RxDecisionBody`; D2 `requireStaff`, `limitStaff`; R `rxView`, `PRESCRIPTIONS_COLLECTION` (`status_createdAt`); `itemsLabel`; `getDeps().files`, `RX_MAX_BYTES`.
- Produces:
  - `type RxQueueRow = { id; patientName; kind: "image" | "pdf"; pages; uploadedAt: string; status: RxStatus; orders: { number; status; itemsLabel; method }[] }`.
  - `listRxQueue(i: { status: RxStatus; after?: string /* id cursor */; limit?: number /* 50 */ }): Promise<{ rows: RxQueueRow[]; next: string | null }>`: pending oldest first; approved and rejected newest decided first.
  - `type RxStaffView = RxQueueRow & { review: { kind; byName; pharmacistRegNo; at; doctorName?; doctorRegNo?; reason?; note?; revoked? } | null; rxDateDay: string | null; validUntilDay: string | null; orders: { number; status; lines: { name; packLabel; qty }[] }[] }`; `getRxForStaff(id: ObjectId, now: Date): Promise<RxStaffView | null>`.
  - `GET /api/admin/prescriptions?status=pending|approved|rejected&after=` (cap `rx.read`) → 200 `{ rows, next }`. `GET …/[id]` → 200 `RxStaffView` | 404. `POST …/[id]/decision` (cap `rx.decide`, `RxDecisionBody`) → 200 `{ status, revoked, cascade }` | 409 `already_reviewed` | 400 with the `RxReviewError` | 403 `pharmacist_reg_required` | 404.
  - `GET …/[id]/file` (cap `rx.file`, `limitStaff("file")`): the same headers as the customer route, one 404 for every miss, `appendAudit(rx.view, meta { via: "admin" })` before any byte (fail closed), and `HEAD` → 405.

- [ ] **Step 1: Write the failing tests** (`tests/int/admin-rx-routes.test.ts`)
  - The queue lists three pending Rx oldest first, each with its linked order's `itemsLabel`; `after` pages.
  - An operations cookie → 403 on all four routes; a pharmacist without a registration number → GET 200 and decision 403 `pharmacist_reg_required`.
  - File read as pharmacist → 200 with `Content-Security-Policy` starting `sandbox`, `nosniff`, `private, no-store`, one `rx.view` row whose actor role is `pharmacist` and `meta.via "admin"`; a malformed id and a missing record → the same 404 body and no audit row; an audit insert that fails → 500 and no body.
  - Decision approve through the route → 200 with the cascade; no Origin → 403.
  - A console spy sees no patient name.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-rx-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), `pnpm exec vitest run --project unit src/server/route-config.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(admin): add the prescription queue and staff prescription routes`.

### Task D6: Staff order actions (PR `feat/admin-order-actions`, Opus)

**Depends on:** D2.

**Files:**
- Create: `src/server/orders/staff-writes.ts`, `src/server/admin/orders.ts`, `tests/int/admin-order-actions.test.ts`.
- Modify: `src/server/orders/order-writers.test.ts` (allowlist `staff-writes.ts`), `docs/dev/architecture.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: O `applyTransition`, `executeRefund`, `withTransaction`, `appendAudit`; D1 `ShipInput`, `STAFF_HOLD_REASONS`, `STAFF_CANCEL_REASONS`, `staffActions`; D2 `StaffContext`.
- Produces:
  - `staff-writes.ts`: `recordCodCollected(i: { orderId: ObjectId; rev: number; now: Date; actor }): Promise<OrderDoc | null>`. It is one `withTransaction` with a `findOneAndUpdate({ _id, rev, status: "delivered", "payment.method": "cod", "payment.codCollectedAt": null }, { $set: { "payment.codCollectedAt": now, updatedAt: now }, $inc: { rev: 1 } })` and `order.cod_collected`.
  - `StaffOrderAction = z.discriminatedUnion("action", [{ action: "confirm" }, { action: "hold", reason: z.enum(STAFF_HOLD_REASONS) }, { action: "pack" }, { action: "ship", ...ShipInput.shape }, { action: "deliver", cashCollected: z.boolean() }, { action: "cancel", reason: z.enum(STAFF_CANCEL_REASONS), note: plainText(1, 500).optional() }, { action: "cod_collected" }])`, each with `expectedRev: z.int().min(0)` (strict objects).
  - `actOnOrder(i: { number: string; body: StaffOrderAction; staff: StaffContext; now: Date }): Promise<{ ok: true; order: OrderDoc; refund: RefundOutcome | null } | { ok: false; error: TransitionErrorCode | "conflict" | "stale" | "not_found" | "not_cod" | "already_collected"; order?: OrderDoc }>`:
    1. `findOne({ number })` (staff read: no owner filter); missing → `not_found`;
    2. `order.rev !== body.expectedRev` → `stale` with the order;
    3. map to `OrderStoreEvent`: `deliver` with `cashCollected` → `codCollectedAt: now` on COD, and `cashCollected: true` on prepaid → `not_cod`; `cod_collected` → `recordCodCollected` (null → `already_collected` or `stale` by re-read);
    4. `applyTransition({ order, event, by: "staff", actor: staff.actor, now })`;
    5. after the commit, a `refund` effect → `executeRefund(order._id, now)`, whose outcome is returned in `refund` (a thrown error is logged by name and answered `refund: "failed"`, left to the cron).

- [ ] **Step 1: Write the failing tests** (`tests/int/admin-order-actions.test.ts`)
  - Confirm, pack, ship and deliver of a COD order with a valid Rx, each with the current `rev` → each ok; four `order.status` rows with the operations actor; deliver with `cashCollected: true` sets `codCollectedAt`.
  - **Review Focus 4:** ship with `{ courier: "Blue Dart", awb: "7743 2209 187", trackingUrl: "https://www.bluedart.com/t?awb=77432209187" }` → `shipment.awb "77432209187"`; `courier: "O'Neil"` or an `http:` URL → zod error before any read, the order unchanged. With N9 merged, the shipped `notifications` rows exist; before it, this case asserts only the order.
  - **Review Focus 3:** two parallel `cancel` actions with the same `expectedRev` on a paid prepaid `confirmed` order → one ok and one `stale` or `conflict`; one fake refund with receipt `rf_<number>`; one history entry. A `ship` with an old `expectedRev` after a `hold` → `stale` with the fresh order.
  - Hold by staff with `rx_query` → `on_hold`; `reason: "address_query"` → zod error.
  - Deliver a COD order with `cashCollected: false`, then `cod_collected` → `codCollectedAt` set and one `order.cod_collected` row; again → `already_collected`.
  - `cancel` from `packed` → `invalid_transition`.
  - A console spy sees no AWB, URL, note or address.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-order-actions.test.ts && pnpm exec vitest run --project unit src/server/orders/order-writers.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), then the full local check.
- [ ] **Step 5: Commit** `feat(admin): move orders through applyTransition as staff`.

### Task D7: Order reads, the dashboard and the order routes (PR `feat/admin-order-routes`)

**Depends on:** D6.

**Files:**
- Create: `src/app/api/admin/dashboard/route.ts`, `src/app/api/admin/orders/route.ts`, `[number]/route.ts`, `[number]/actions/route.ts`, `tests/int/admin-order-routes.test.ts`.
- Modify: `src/server/admin/orders.ts` (reads), `src/server/orders/orders.ts` (index `createdAt_desc`), `docs/dev/architecture.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: D6 `actOnOrder`, `StaffOrderAction`; D1 `staffActions`, `istDayRange`; `getRxSnapshot`, `rxView`; `itemsLabel`; `appendAudit`.
- Produces:
  - `StaffOrderFilter = z.strictObject({ status: z.enum(ORDER_STATUSES).optional(), queue: z.enum(["check_blocked", "refund_blocked", "refund_pending", "cod_to_collect", "return_open"]).optional(), number: z.string().regex(/^AAR-\d{4}-\d{5,}$/).optional(), after: objectIdHex.optional() })`.
  - `type StaffOrderRow = { number; status; placedAt; customerName; itemsLabel; packs; payablePaise; method; paymentStatus; rxStatus: RxListItem["status"] | null; flags: { checkBlocked; refundBlocked: RefundBlock | null; codToCollect; returnOpen }; updatedAt; rev }`; `listOrdersForStaff(filter): Promise<{ rows: StaffOrderRow[]; next: string | null }>` (50 a page, oldest change first).
  - `type StaffOrderView = StaffOrderRow & { lines: OrderLine[]; totals; address: AddressSnapshot; payment: { method; status; paidAt; codCollectedAt; refund: OrderRefund | null; checkBlocked: boolean }; shipment; cancel; return; history: StatusHistoryEntry[]; rx: { id; status } | null; actions: StaffAction[] }`; `getOrderForStaff(number, staff, now): Promise<StaffOrderView | null>`, which appends `order.view` (fail closed).
  - `dashboardCounts(now): Promise<{ rxPending: number; toPack: number; toShip: number; today: { total: number; cod: number; prepaid: number }; queues: { mismatches: number; checkBlocked: number; refundsBlocked: number; codToCollect: number; returnsOpen: number; deadNotifications: number | null } }>` (`mismatches` from D8 and `deadNotifications` from D13 are 0 and `null` until those tasks fill them).
  - `GET /api/admin/dashboard` (cap `dashboard.read`), `GET /api/admin/orders` (cap `orders.read`; query parsed with `StaffOrderFilter`), `GET /api/admin/orders/[number]` (404 `not_found` for a malformed or missing number), `POST /api/admin/orders/[number]/actions` (cap `orders.act`, `StaffOrderAction`) → 200 `{ order: StaffOrderView, refund }` | 409 `{ error, order? }` | 400 | 404.

- [ ] **Step 1: Write the failing tests** (`tests/int/admin-order-routes.test.ts`)
  - Dashboard with 2 pending Rx, 1 confirmed, 1 packed and 3 orders created today in IST (one at 00:10 IST, which is the previous UTC day) → `{ rxPending: 2, toPack: 1, toShip: 1, today.total: 3 }`.
  - `status=placed` lists oldest change first; `queue=refund_blocked` lists only orders with `payment.refund.blocked`; a `number` filter finds one order.
  - Detail → `actions` for a packed order are `["ship", "hold"]`; one `order.view` row per GET; the audit insert failing → 500 and no body.
  - A pharmacist → detail 200 and actions POST 403; operations → 200 for both.
  - POST `ship` with a stale `expectedRev` → 409 `{ error: "stale", order }`.
  - A console spy sees no customer name or address.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-order-routes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), `pnpm exec vitest run --project unit src/server/route-config.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(admin): add the order list, detail, actions and dashboard routes`.

### Task D8: Payment and refund queues (PR `feat/admin-payment-queues`, Opus)

**Depends on:** D6, D7.

**Files:**
- Create: `src/server/admin/queues.ts`, `src/app/api/admin/queues/mismatches/route.ts`, `mismatches/resolve/route.ts`, `src/app/api/admin/orders/[number]/payment-check/route.ts`, `[number]/refund/route.ts`, `tests/int/admin-queues.test.ts`.
- Modify: `src/server/orders/staff-writes.ts` (`clearPaymentCheckBlock`, `unblockRefund`, `setRefundedExternally`), `src/server/orders/payment.ts` (`CaptureSource` gains `"staff"`), `src/server/admin/orders.ts` (`dashboardCounts.queues.mismatches`), `docs/dev/architecture.md`, `docs/dev/runbooks/resolve-a-payment-mismatch.md` (new), `CHANGELOG.md`.

**Interfaces:**
- Consumes: O `capturePayment`, `executeRefund`, `RefundBlock`, the `payment.mismatch` row shape; `getDeps().payments.fetchPayment`, `fetchOrderPayments`, `GatewayError`; N9 `enqueueRefunded` (if merged); D2 `StaffContext`.
- Produces:
  - `type MismatchRow = { orderNumber; orderId; paymentId; reason: "order" | "amount" | "refunded" | "state"; source; amountPaise; expectedPaise; at }`; `listOpenMismatches(): Promise<MismatchRow[]>` (an aggregate on `action_at`: `payment.mismatch` rows minus the `payment.mismatch_resolved` rows with the same `target.id` and `meta.paymentId`).
  - `ResolveMismatchBody = z.strictObject({ orderId: objectIdHex, paymentId: z.string().regex(/^pay_[A-Za-z0-9_-]{1,60}$/), resolution: z.enum(["refunded_in_dashboard", "no_refund_needed"]), why: z.enum(["duplicate_report", "test_payment", "other"]).optional() })`.
  - `resolveMismatch(i: { body; staff; now }): Promise<{ ok: true } | { ok: false; error: "not_found" | "not_refunded_at_gateway" | "gateway_unavailable" | "already_resolved" | "forbidden" }>`: an open mismatch must exist; `refunded_in_dashboard` needs `fetchPayment(paymentId).amountRefundedPaise ≥ amountPaise`; `no_refund_needed` needs the `admin` role and `why`; the row is written with `dedupeKey payment.mismatch_resolved:<orderId>:<paymentId>` (a repeat → `already_resolved`).
  - `staff-writes.ts`:
    - `clearPaymentCheckBlock(i: { orderId; rev; now; actor }): Promise<OrderDoc | null>`, conditional on `checkBlocked: true`, which sets `checkBlocked: false` and `checkErrors: 0`, plus `payment.check_resolved` (`meta { action: "released" }`).
    - `unblockRefund(i: { orderId; rev; now; actor }): Promise<OrderDoc | null>`, conditional on `payment.refund.blocked` being `rejected` or `payments_disabled`, which sets it to null, plus `refund.retry`.
    - `setRefundedExternally(i: { orderId; rev; refundId; now; actor }): Promise<OrderDoc | null>`, conditional on `blocked` being `already_refunded` or `amount_mismatch` and `payment.status: "refund_pending"`, which sets `payment.status: "refunded"`, `refund.id`, `refund.processedAt` and `refund.blocked: null`, plus `refund.resolved` (`meta { reason, amountPaise }`) and N9's `enqueueRefunded` in the same transaction.
  - `PaymentCheckBody = z.strictObject({ action: z.enum(["recheck", "cancel_unpaid"]), expectedRev })`; `resolvePaymentCheck(…)`: `recheck` → `fetchOrderPayments`; a captured payment → `capturePayment(source "staff")` → `{ ok: true, outcome }`; none → `clearPaymentCheckBlock`; a `GatewayError` → `gateway_unavailable`. `cancel_unpaid` → `applyTransition(cancel, by "staff", reason "payment_not_completed")` plus `payment.check_resolved` (`meta { action: "cancelled" }`).
  - `RefundActionBody = z.strictObject({ action: z.enum(["retry", "mark_refunded"]), refundId: z.string().regex(/^rfnd_[A-Za-z0-9_-]{1,60}$/).optional(), expectedRev })`; `resolveBlockedRefund(…)`: `retry` on `already_refunded` or `amount_mismatch` → `not_retryable`; else `unblockRefund`, then `executeRefund` → `{ ok: true, refund }`. `mark_refunded` needs `refundId` and `fetchPayment` showing `amountRefundedPaise ≥ amountPaise` (the captured amount), else `not_refunded_at_gateway`.
  - Routes (cap `queues.act`): `GET /api/admin/queues/mismatches` → `{ rows }`; `POST …/mismatches/resolve`; `POST /api/admin/orders/[number]/payment-check`; `POST /api/admin/orders/[number]/refund`.

- [ ] **Step 1: Write the failing tests** (`tests/int/admin-queues.test.ts`, the fake gateway)
  - A captured duplicate payment on a placed order (O10 `state` mismatch) → listed once even after three `capturePayment` reports; `refunded_in_dashboard` before the fake shows a refund → `not_refunded_at_gateway`; after a fake refund → ok and the row leaves the queue; again → `already_resolved`; `no_refund_needed` by operations → `forbidden`.
  - A `checkBlocked` order whose fake gateway order has a captured payment → `recheck` → `placed`, one `payment.paid` row with `source "staff"`; with none → `checkBlocked false`, `checkErrors 0`; `cancel_unpaid` → `cancelled` with reason `payment_not_completed`.
  - Blocked `rejected` → `retry` → the fake holds one refund and the order is `refunded` or has a `refund.id`; blocked `already_refunded` → `retry` → `not_retryable`; `mark_refunded` with the fake showing the payment refunded → `refunded`, `refund.resolved` row; with the fake not refunded → `not_refunded_at_gateway` and nothing written.
  - Stale `expectedRev` on each action → `stale`.
  - A console spy sees no payment amount text beyond ids and codes.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-queues.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, and write the runbook (how to refund a payment by hand in the Razorpay dashboard and then resolve it).
- [ ] **Step 4: Run** it (expected: PASS), `pnpm exec vitest run --project int tests/int/payment-capture.test.ts tests/int/reconcile.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(admin): resolve payment mismatches, blocked checks and blocked refunds`.

  Split seam if over 400 lines: the mismatch queue in a first PR, then check-blocked and blocked refunds.

### Task D9: Returns (PR `feat/admin-returns`, Opus)

**Depends on:** D6.

**Files:**
- Create: `src/server/admin/returns.ts`, `src/app/api/admin/orders/[number]/return/route.ts`, `tests/int/admin-returns.test.ts`.
- Modify: `src/server/orders/orders.ts` (`OrderDoc.return?`; `DUE_REFUND`, `listRequestedRefunds` and `stampRefundPolled` widened), `src/server/orders/staff-writes.ts` (`openReturn`, `decideReturn`), `tests/int/order-refunds.test.ts` (a delivered returned order is due), `docs/dev/architecture.md`, `AGENTS.md` (Order state machine: "a delivered order may carry an approved return, refunded like a cancel"), `CHANGELOG.md`.

**Interfaces:**
- Consumes: D1 `RETURN_REASONS`, `returnWindow`; O `executeRefund`; D2 `StaffContext`.
- Produces:
  - `OrderDoc.return?: { reason: ReturnReason; reportedAt: Date; openedAt: Date; openedBy: ObjectId; status: "open" | "approved" | "rejected"; decidedAt: Date | null; decidedBy: ObjectId | null; settlement: "gateway" | "offline" | null; note: string | null }` (`note` at most 500 characters, staff only, never logged).
  - `DUE_REFUND` becomes `{ $or: [{ status: "cancelled" }, { status: "delivered", "return.status": "approved" }], …the rest unchanged }`, and the same predicate replaces `status: "cancelled"` in `listRequestedRefunds` and `stampRefundPolled`.
  - `staff-writes.ts`: `openReturn(i: { orderId; rev; reason; reportedAt; note; now; actor }): Promise<OrderDoc | null>`, conditional on `status: "delivered"` and no `return`, plus `return.open`; `decideReturn(i: { orderId; rev; decision: "approve" | "reject"; now; actor }): Promise<OrderDoc | null>`, conditional on `return.status: "open"`. An approved prepaid `paid` order also sets `payment.status: "refund_pending"` and initialises `payment.refund` (`settlement "gateway"`). An approved COD order sets `settlement "offline"`. Both append `return.decide`.
  - `ReturnBody = z.discriminatedUnion("action", [{ action: "open", reason: z.enum(RETURN_REASONS), reportedAt: z.iso.datetime(), note: plainText(1, 500).optional(), expectedRev }, { action: "approve", expectedRev }, { action: "reject", expectedRev }])`; `actOnReturn(i: { number; body; staff; now }): Promise<{ ok: true; order: OrderDoc; refund: RefundOutcome | null } | { ok: false; error: "not_found" | "stale" | "not_delivered" | "return_exists" | "no_open_return" | ReturnType<typeof returnWindow> }>`. The delivered time is the `at` of the last history entry whose `to` is `delivered`. After an approved prepaid return commits, `executeRefund` runs.
  - `POST /api/admin/orders/[number]/return` (cap `returns.act`).

- [ ] **Step 1: Write the failing tests** (`tests/int/admin-returns.test.ts`)
  - A prepaid order delivered at T: open with `reportedAt` T + 47 h → `open`; approve → `refund_pending`, the fake holds one refund with receipt `rf_<number>`, `executeRefund` → `requested` or `processed`; status stays `delivered`.
  - `reportedAt` T + 48 h + 1 ms → `window_closed`; before T → `reported_before_delivery`; a `shipped` order → `not_delivered`; a second open → `return_exists`.
  - COD approve → `settlement "offline"`, `payment.status` unchanged, no gateway call.
  - The reconcile cron's refund step picks up an approved return whose first refund call failed (`unavailable`), and its poll settles a requested one (`order-refunds.test.ts` and `reconcile.test.ts` cases).
  - A cancelled order's refund still behaves exactly as before: the O9 suites stay green.
  - A console spy sees no return note.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-returns.test.ts tests/int/order-refunds.test.ts tests/int/reconcile.test.ts`. Expected: FAIL (new cases).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), then the full local check.
- [ ] **Step 5: Commit** `feat(orders): make an approved return's refund due`, then `feat(admin): record returns and refund approved ones`.

### Task D10: Product and category edits (PR `feat/admin-products`)

**Depends on:** D2.

**Files:**
- Create: `src/server/catalogue/admin.ts`, `src/app/api/admin/products/route.ts`, `[slug]/route.ts`, `src/app/api/admin/categories/[slug]/route.ts`, `tests/int/admin-products.test.ts`.
- Modify: `docs/dev/architecture.md`, `docs/dev/runbooks/change-an-mrp.md` (the admin path first), `docs/dev/runbooks/add-a-category.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: D1 `mrpNeedsConfirm`, `MAX_MRP_PAISE`; `PRODUCTS_COLLECTION`, `CATEGORIES_COLLECTION`, `Product`, `CATEGORY_SLUGS`, `CategoryStatus`, `sellingPricePaise`; `revalidateCatalogue` (routes); `withTransaction`, `appendAudit`.
- Produces:
  - `type StaffProductRow = { slug; name; packLabel; category; mrpPaise; mrpSource; sellingPaise; imageSource; needsPhotoSwap: boolean; active; thumb: ProductImage; updatedAt: string }`; `listProductsForStaff(f: { needsPhotoSwap?: boolean; category?: CategorySlug; active?: boolean }): Promise<StaffProductRow[]>` (all products, including inactive).
  - `ProductEditBody = z.strictObject({ expectedUpdatedAt: z.iso.datetime(), name: z.string().trim().min(1).max(80).optional(), composition: z.array(CompositionItem).min(1).max(6).optional(), dosageForm: …max(40).optional(), packLabel: …max(40).optional(), mrpPaise: z.int().min(MIN_MRP_PAISE).max(MAX_MRP_PAISE).optional(), category: z.enum(CATEGORY_SLUGS).optional(), active: z.boolean().optional(), confirmLargeMrpChange: z.boolean().optional() })`.
  - `updateProduct(i: { slug; body; staff; now }): Promise<{ ok: true; row: StaffProductRow } | { ok: false; error: "not_found" | "stale" | "confirm_required" | "no_change" }>`: one transaction with `updateOne({ slug, updatedAt: expected }, { $set })` (an MRP sets `mrpSource: "admin"`) plus `product.update` (`meta { slug, fields: "a,b", mrpFrom?, mrpTo? }`).
  - `CategoryEditBody = z.strictObject({ name: z.string().trim().min(2).max(40).optional(), status: CategoryStatus.optional() })`; `updateCategory(i: { slug; body; staff; now })` → `category.update`.
  - Routes (cap `products.edit`): `GET /api/admin/products?needsPhotoSwap=1&category=&active=`, `GET` and `PATCH /api/admin/products/[slug]`, `PATCH /api/admin/categories/[slug]`. Each PATCH calls `revalidateCatalogue()` after an ok result, never before.

- [ ] **Step 1: Write the failing tests** (`tests/int/admin-products.test.ts`, the seeded catalogue)
  - `needsPhotoSwap=1` lists exactly the 8 seeded products whose `imageSource` is not `aarvion` (7 `win2age` and `caftop`); none of the Sacuwin packs.
  - PATCH `bemptor-r40` MRP 63000 → 65000 → ok, `mrpSource "admin"`, `sellingPaise 63000`, a `product.update` row with `mrpFrom 63000, mrpTo 65000`, and the `revalidateTag` mock called with `"catalogue"` once; 63000 → 90000 without `confirmLargeMrpChange` → 409 `confirm_required` and no revalidate; 2099 → 400.
  - A stale `expectedUpdatedAt` → 409 `stale`. `active: false` → the public `getProductBySlug` returns null after revalidation.
  - Category status `coming_soon` → `live` → a `category.update` row.
  - Operations → 403; no Origin → 403.
  - A placed order's line keeps its `mrpPaise` after the MRP edit (the snapshot).
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-products.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), then the full local check.
- [ ] **Step 5: Commit** `feat(admin): edit products, MRPs and categories with revalidation`.

### Task D11: Product photos and the media route (PR `feat/admin-product-photos`)

**Depends on:** D10.

**Files:**
- Create: `src/server/catalogue/photos.ts`, `photos.test.ts`, `src/app/media/products/[slug]/[file]/route.ts`, `src/app/api/admin/products/[slug]/photos/route.ts`, `[slug]/images/route.ts`, `tests/int/admin-product-photos.test.ts`.
- Modify: `src/server/catalogue/schema.ts` (+ test: `ProductImage.src` also accepts `/media/products/…`), `src/server/providers/file-keys.ts` (+ test: `products/<slug>/(cutout-)?<sha8>.webp` keys), `src/server/catalogue/admin.ts` (`setProductImages`), `next.config.ts` (`images.localPatterns` gains `/media/products/**` beside `/products/**`), `docs/dev/runbooks/swap-a-product-photo.md` (the admin path first; the git path stays for the seed), `docs/dev/architecture.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: `getDeps().files`; sharp; `readCappedBytes`; D10 `updateProduct` conventions; `ImageSource`.
- Produces:
  - `PRODUCT_PHOTO_MAX_BYTES = 4_194_304`; `processProductPhoto(bytes: Uint8Array, kind: "photo" | "cutout"): Promise<{ webp: Uint8Array; width: number; height: number; sha8: string } | { error: "unsupported_type" | "too_large" | "too_many_pixels" | "animated" | "corrupt" }>` (magic bytes for JPEG, PNG or WebP; `limitInputPixels: 25_000_000`; `rotate()`; resize `fit: "inside"` to 1600; a cutout keeps alpha; `webp({ quality: 85 })`; no metadata).
  - `productPhotoKey(slug, sha8, kind)` → `products/<slug>/<sha8>.webp` or `products/<slug>/cutout-<sha8>.webp`; `mediaSrcFor(key)` → `/media/<key>`; `MediaSrc = z.string().regex(/^\/media\/products\/[a-z0-9-]+\/(cutout-)?[0-9a-f]{8}\.webp$/)`.
  - `POST /api/admin/products/[slug]/photos?kind=photo|cutout` (cap `products.edit`, raw body, `Content-Length` at most 4 MiB, else 413) → 201 `{ image: { src, width, height } }`. It stores the file (an existing key is the same content: 200) and does not change the product.
  - `ImagesBody = z.strictObject({ expectedUpdatedAt, images: z.array(z.string()).min(1).max(6), cutout: z.string().nullable(), imageSource: ImageSource, alt?: never })`; `setProductImages(i)`: every `src` must be `/media/products/<this slug>/…` and present in the store (`files.get` with `maxBytes` 1). It sets `images` (alt `"<name> pack, photo i of N"`), `cutout` (alt `"<name> pack"`) and `imageSource`, plus `product.photos` (`meta { slug, count, cutout: boolean, imageSource }`). The route then revalidates.
  - `GET /media/products/[slug]/[file]` (public): `await connection()`; `slug` matches `Slug` and `file` matches `^(cutout-)?[0-9a-f]{8}\.webp$`, else 404; it serves the stored bytes with `Content-Type: image/webp`, `Cache-Control: public, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`, and a 404 for a missing file. It never serves another prefix.

- [ ] **Step 1: Write the failing tests**
  - `photos.test.ts`: a JPEG with EXIF orientation 6 comes out rotated with no EXIF; a 6000 × 5000 PNG → `too_many_pixels`; an animated WebP → `animated`; HTML bytes named `.jpg` → `unsupported_type`; the same input twice → the same `sha8`.
  - `schema.test.ts`: `/media/products/hyloage/0a1b2c3d.webp` passes; `/media/rx/u/x.webp` and `https://x/y.webp` fail.
  - `tests/int/admin-product-photos.test.ts`: upload, then `PUT images` with `imageSource "aarvion"` → the product is no longer in `needsPhotoSwap`, `cutout` is null, one `product.photos` row, revalidation called; a `src` of another slug → 400; a `src` never uploaded → 400; a 4 MiB + 1 byte body → 413 before any decode. The media route serves the uploaded file with the immutable header, answers `/media/products/hyloage/../../rx/x` with 404, and never serves an `rx/` key. Operations → 403 on upload.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/server/catalogue src/server/providers && pnpm exec vitest run --project int tests/int/admin-product-photos.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), then the full local check (`pnpm build` must accept the `localPatterns` change; `e2e/catalogue.spec.ts` stays green).
- [ ] **Step 5: Commit** `feat(admin): upload and swap product photos served from immutable URLs`.

  Split seam if over 400 lines: `photos.ts`, the key and schema changes and the media route in a first PR.

### Task D12: Add a product (PR `feat/admin-add-product`)

**Depends on:** D11.

**Files:**
- Create: `src/app/api/admin/products/route.ts` (POST beside D10's GET), `tests/int/admin-add-product.test.ts`.
- Modify: `src/server/catalogue/admin.ts` (`createProduct`), `docs/dev/runbooks/add-a-product.md` (the admin path first), `docs/missing-products.md` (how to add one), `CHANGELOG.md`.

**Interfaces:**
- Consumes: D10, D11; `Product`, `Slug`, `Schedule`.
- Produces: `ProductCreateBody = z.strictObject({ slug: Slug, name, familySlug: Slug, variantLabel: z.string().max(20).nullable(), category, composition, dosageForm, packLabel, mrpPaise: z.int().min(MIN_MRP_PAISE).max(MAX_MRP_PAISE).nullable() /* null → DEFAULT_MRP_PAISE with mrpSource "default" */, schedule: Schedule, rxRequired: z.boolean(), manufacturer: z.string().max(120).nullable(), marketer: z.string().min(1).max(120), images: z.array(MediaSrc).min(1).max(6), cutout: MediaSrc.nullable(), imageSource: ImageSource })`. `createProduct(i: { body; staff; now })` → `{ ok: true; row } | { ok: false; error: "slug_taken" | "image_missing" | "rx_rule" }`. It inserts `active: false`, `sortOrder` max + 1 and `internalNotes: null`, runs `Product.parse` before the insert, and appends `product.create`. The route revalidates.

- [ ] **Step 1: Write the failing tests**: create `vildage-m-50-1000` with an uploaded photo → inactive, `mrpSource "admin"`, not public; then a D10 PATCH `active: true` → public after revalidation; the same slug again → 409 `slug_taken`; schedule `H` with `rxRequired: false` → 400 `rx_rule`; `mrpPaise: null` → 40400 with `mrpSource "default"`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-add-product.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), then the full local check.
- [ ] **Step 5: Commit** `feat(admin): add new products, created inactive`.

### Task D13: Notification dead letters (PR `feat/admin-notifications`)

**Depends on:** D2, N5, N6.

**Files:**
- Create: `src/app/api/admin/notifications/route.ts`, `[id]/resend/route.ts`, `src/app/api/admin/orders/[number]/notifications/route.ts`, `tests/int/admin-notifications.test.ts`.
- Modify: `src/server/notifications/outbox.ts` (`listForStaff`, `requeueNotification`; `NotificationDoc` gains `resends?: number`, `resentAs?: ObjectId`), `src/server/admin/orders.ts` (`dashboardCounts.queues.deadNotifications`), `docs/dev/architecture.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: N5 `NotificationDoc`, `NOTIFICATIONS_COLLECTION`, `listForOrder`; D2.
- Produces:
  - `type StaffNotificationRow = { id; orderNumber; type; channel; status; attempts; lastError; toMasked; createdAt; sentAt; resentAs: string | null }` (never `vars.link`, never a destination); `listForStaff(f: { status: "dead"; after?: string }): Promise<{ rows; next }>`.
  - `requeueNotification(i: { id: ObjectId; confirmUnknownSms: boolean; staff; now }): Promise<{ ok: true; newId: string } | { ok: false; error: "not_found" | "not_dead" | "confirm_required" | "already_resent" }>`. In one transaction: `findOneAndUpdate({ _id, status: "dead", resentAs: { $exists: false } }, { $inc: { resends: 1 } })`; an SMS with `lastError "outcome_unknown"` and no confirmation → abort, `confirm_required`. Then `insertOne` a copy with `dedupeKey: <original>:r<resends>`, `status "pending"`, `attempts 0`, `nextAttemptAt now`, `createdAt now` and a fresh `expiresAt`; set the original's `resentAs`; append `notify.resend` (`meta { notificationId, type, channel }`).
  - `GET /api/admin/notifications?status=dead` and `GET /api/admin/orders/[number]/notifications` (cap `orders.read`), `POST /api/admin/notifications/[id]/resend` (cap `notify.act`, body `{ confirmUnknownSms: boolean }`).

- [ ] **Step 1: Write the failing tests**: a dead email → resend → a new `pending` row with key `…:email:r1`, and the next `sendDueNotifications` sends it once; a second resend of the original → `already_resent`; a dead SMS `outcome_unknown` without confirmation → `confirm_required`, with → ok; a `sent` row → `not_dead`; the list JSON has no `vars` and no string matching the seeded user's phone or email; a pharmacist → 403 on resend.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-notifications.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), `pnpm exec vitest run --project int tests/int/notify-outbox.test.ts tests/int/notify-send.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(admin): list dead notifications and resend them`.

### Task D14: Admin shell, sign-in gate and idle timeout (PR `feat/admin-shell`)

**Depends on:** D2.

**Files:**
- Create: `src/app/(admin)/layout.tsx`, `src/app/(admin)/admin/page.tsx` (placeholder body; D15 fills it), `src/components/admin/{admin-copy.ts,admin-api.ts,admin-api.test.ts,admin-shell.tsx,admin-gate.tsx,admin-gate.test.tsx,idle-timer.ts,idle-timer.test.ts}`, `src/components/admin/boundary.test.ts`, `src/styles/admin.css` (Shell, Controls, Status chips, Tables and Responsive sections of `design/prototype/css/admin.css`).
- Modify: `src/app/globals.css` (import `admin.css` into `layer(components)`), `next.config.ts` (`headers()`: `X-Robots-Tag: noindex, nofollow` on `/admin/:path*` and `/api/admin/:path*`) and its test, `src/app/robots.ts` (+ `seo.test.ts`: production disallows `/admin`), `docs/dev/architecture.md` (the `(admin)` group), `CHANGELOG.md`.

**Interfaces:**
- Consumes: D2 `GET /api/admin/me`; D1 `can`, `StaffCap`; `toast()`, `announce()`; `ROUTES.login`; `sanitizeNext` (allows `/admin`).
- Produces:
  - `admin-api.ts`: `adminFetch<T>(path: string, init?: { method?: "GET" | "POST" | "PATCH" | "PUT"; body?: unknown; raw?: Blob }): Promise<{ ok: true; data: T } | { ok: false; status: number; error: string; data?: unknown }>` (never throws, 15 s timeout, `same-origin` credentials). A 401 dispatches `ADMIN_SIGNED_OUT_EVENT`.
  - `AdminGate` (client): loads `/api/admin/me` after hydration. 401 → the panel "Sign in to the staff admin" with a link to `/login?next=/admin` (and `next` set to the current admin path); 403 → "This account has no staff access." (awaiting owner approval); ok → `AdminShell` with `me` in context (`useStaff(): StaffMe`).
  - `AdminShell`: the prototype shell (skip link, "Staff admin" brand, the nav Dashboard, Prescriptions, Orders, Queues, Products, Staff with each item shown only when `can(me, …)` allows it, the signed-in name and role, "Sign out"). There is no "Example data" banner.
  - `idle-timer.ts`: `createIdleTimer(i: { warnMs: 1_680_000; idleMs: 1_800_000; now: () => number; onWarn(remainingMs): void; onExpire(): void }): { activity(): void; stop(): void }`. `pointerdown`, `keydown` and `wheel` count as activity, but not while the warning shows. The warning toast is the prototype's ("You will be signed out in <m:ss> because of inactivity.", "Stay signed in", "Sign out"). Expiry calls `POST /api/auth/logout` and shows the gate's sign-in panel with "You were signed out after 30 minutes without activity." (awaiting owner approval).
  - The layout: `metadata = { title: { template: "%s · Aarvion admin", default: "Aarvion admin" }, robots: { index: false, follow: false } }`; no store chrome; exactly one `LiveRegion` (the root layout's).

- [ ] **Step 1: Write the failing tests**
  - `boundary.test.ts`: no file under `src/app/(store)`, `src/app/(checkout)`, `src/app/layout.tsx` or `src/components/**` outside `admin/` imports `@/components/admin` or `@/app/(admin)`.
  - `idle-timer.test.ts` (fake clock): activity at 27 minutes postpones the warning; no activity → `onWarn` at 28 minutes with 120,000 ms remaining; activity during the warning does not reset it; `onExpire` at 30 minutes.
  - `admin-gate.test.tsx`: 401 → the sign-in link `href="/login?next=%2Fadmin"`; 403 → the no-access sentence; a pharmacist sees Prescriptions and not Products; an `ADMIN_SIGNED_OUT_EVENT` → the sign-in panel.
  - `admin-api.test.ts`: a timeout → `{ ok: false, status: 0, error: "network" }`.
  - `next.config` test: `/admin/orders` and `/api/admin/me` get `X-Robots-Tag`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/admin && pnpm exec vitest run --project unit src/components/admin src/app scripts/next-config.test.ts src/styles`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS) and the full local check; `e2e/budgets.spec.ts` must pass at the unchanged ratchets. **Visual:** `node scripts/shoot.mjs http://localhost:3341/admin .impeccable/review/admin-shell 1440,390` against `design/prototype/admin/index.html`, and `?state=idle-warning` for the toast.
- [ ] **Step 5: Commit** `feat(admin): add the admin shell, staff gate and idle sign-out`.

  Split seam if over 400 lines: `admin.css` with the layout in a first PR.

### Task D15: Dashboard page (PR `feat/admin-dashboard`)

**Depends on:** D14, D7.

**Files:**
- Create: `src/components/admin/dashboard.tsx`, `dashboard.test.tsx`.
- Modify: `src/app/(admin)/admin/page.tsx`, `src/styles/admin.css` (the Dashboard section), `admin-copy.ts`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: D7 `GET /api/admin/dashboard`, `GET /api/admin/prescriptions?status=pending` (5 rows; only with `rx.read`), `GET /api/admin/orders?status=confirmed`.
- Produces: `Dashboard`: the four count cells ("Rx awaiting review", "Orders to pack", "Orders to ship", "Today's orders" with "N online, M COD"), "Prescriptions waiting longest" with "Open queue", "Ready to pack" with "Open orders", and a "Needs attention" list of the non-zero `queues` counts linking to `/admin/queues#<queue>` (awaiting owner approval). There is no "Recent activity" feed (it was example data). Refresh happens on window focus and with a "Refresh" button.

- [ ] **Step 1: Write the failing tests**: the counts render from a mocked response; an operations user sees no prescriptions table and no request to `/api/admin/prescriptions`; a zero queue is not listed; `focus` triggers one refetch and a timer triggers none (fake timers advanced 10 minutes → 0 extra calls).
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/admin/dashboard.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS) and the full local check. **Visual** against `design/prototype/admin/index.html` at 1440 and 390.
- [ ] **Step 5: Commit** `feat(admin): add the dashboard`.

### Task D16: Sandboxed PDF viewer (PR `feat/admin-rx-viewer`, Opus)

**Depends on:** D5.

**Files:**
- Create: `scripts/copy-pdfjs.ts`, `scripts/copy-pdfjs.test.ts`, `public/admin-viewer/pdf.html`, `public/admin-viewer/viewer.mjs`, `public/admin-viewer/viewer.css`, `src/components/admin/rx-viewer.tsx`, `rx-viewer.test.tsx`, `e2e/admin-viewer.spec.ts`, `tests/fixtures/rx/openaction-js.pdf` (generated by the test helper `pdf()` if it can express it, else committed with a provenance note).
- Modify: `package.json` (`pdfjs-dist` exact version; `predev`, `prebuild` and `vercel-build` run `copy-pdfjs`), `.gitignore` (`public/admin-viewer/pdfjs/`), `next.config.ts` (`headers()` for `/admin-viewer/:path*`: the frame CSP on `pdf.html`, `Access-Control-Allow-Origin: *`, `Cross-Origin-Resource-Policy: cross-origin`, `X-Content-Type-Options: nosniff`), `scripts/deps-policy.test.ts` (allow `pdfjs-dist` for the viewer only), `docs/decisions/stack.md` (why pdfjs-dist and the version floor), `docs/dev/architecture.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: D5 `GET /api/admin/prescriptions/[id]/file`.
- Produces:
  - `viewer.mjs` (runs inside the frame): imports `./pdfjs/pdf.worker.min.mjs`, then `./pdfjs/pdf.min.mjs`. It sets `GlobalWorkerOptions.workerSrc` unused (fake worker), listens for exactly one `message` whose `data` is `{ type: "render", bytes: ArrayBuffer, scale: number }` from `window.parent`, and calls `getDocument({ data, isEvalSupported: false, enableXfa: false, disableFontFace: false, standardFontDataUrl: "./pdfjs/standard_fonts/", useSystemFonts: false, stopAtErrors: true })`. Each page (at most 20) renders to a `<canvas>` with `annotationMode: AnnotationMode.DISABLE`; there is no text layer and no link handling. It posts `{ type: "rendered", pages }` or `{ type: "error" }` back with target `"*"` (the parent checks `event.source`).
  - `RxViewer({ rxId, kind, pages })` (client): fetches the file once through `adminFetch(raw)`. An image renders as `<img src={blob:}>` with zoom buttons (fit, 100%, 200%) and keyboard `+`/`-`. A PDF renders `<iframe sandbox="allow-scripts" src="/admin-viewer/pdf.html" title="Prescription file" referrerpolicy="no-referrer">`; on its `load` it posts the bytes (transferred) and accepts messages only when `event.source === iframe.contentWindow`. The blob URL is revoked on unmount. There is no download button.
  - `copy-pdfjs.ts`: copies from `node_modules/pdfjs-dist` into `public/admin-viewer/pdfjs/` and writes `version.json`; it fails when the installed version is below 4.2.67.

- [ ] **Step 1: Write the failing tests**
  - `copy-pdfjs.test.ts`: after a run, `version.json` equals `package.json`'s pinned version; `cmaps/` is absent.
  - `rx-viewer.test.tsx`: the iframe's `sandbox` attribute is exactly `"allow-scripts"`; a `message` from another source is ignored; unmount revokes the blob URL.
  - `e2e/admin-viewer.spec.ts` (**Review Focus 2**; a pharmacist signed in, a seeded PDF Rx built from `tests/fixtures/rx/openaction-js.pdf` and `viewer-root-confusion.pdf`, inserted directly so the upload check does not refuse them): the page shows one canvas per page; `page.on("request")` sees, after the file fetch, only `/admin-viewer/` URLs; `page.on("popup")` never fires; `frame.evaluate(() => document.cookie)` throws (opaque origin); `frame.evaluate(() => window.parent.document)` throws; the response for `pdf.html` carries the ruling's CSP; `collectConsoleErrors` shows no CSP violation from our own assets.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit scripts/copy-pdfjs.test.ts && pnpm exec vitest run --project ui src/components/admin/rx-viewer.test.tsx`, and `pnpm test:e2e e2e/admin-viewer.spec.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** If pdf.js cannot render inside the opaque-origin frame (module CORS or the fake worker), stop and report with the error: the fallback in the viewer ruling is a design change for the coordinator.
- [ ] **Step 4: Run** them (expected: PASS) and the full local check, then a manual check in Safari and Firefox recorded in the PR body.
- [ ] **Step 5: Commit** `build(admin): copy pinned pdf.js into the admin viewer at build time`, then `feat(admin): render prescription PDFs with pdf.js in a sandboxed frame`.

### Task D17: Prescription queue and review pages (PR `feat/admin-rx-pages`)

**Depends on:** D16, D14.

**Files:**
- Create: `src/app/(admin)/admin/prescriptions/page.tsx`, `src/app/(admin)/admin/prescriptions/[id]/page.tsx`, `src/components/admin/{rx-queue.tsx,rx-review.tsx,rx-decision-form.tsx,rx-review.test.tsx,rx-queue.test.tsx}`.
- Modify: `src/styles/admin.css` (Drawer, Forms, Prescription review, Dialog sections), `admin-copy.ts`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: D5 routes and types (`import type`); D16 `RxViewer`; R `RX_REJECT_REASONS`; `ErrorSummary`, `TextField`, `Radio`, `Checkbox`, `Button`.
- Produces:
  - `/admin/prescriptions`: the prototype table (Rx, Customer, Order, File, Uploaded, Waiting, Status) with tabs Awaiting review, Approved and Rejected, arrow-key row navigation and Enter to open, as in the prototype.
  - `/admin/prescriptions/[id]` (the id read with `useParams()` in a leaf Suspense, like O's order page): the viewer beside the linked orders' items (name, pack, qty). For a pending Rx, the approve form has "Doctor's name", "Doctor's registration no.", "Prescription date", "Valid until (optional)" with the hint "Leave empty to use 6 months from the prescription date." and the live computed last day, the attestation checkbox (ruling text) and "Approve". The reject form has the six reasons with prototype labels where they match (else awaiting owner approval), "Note to the customer (optional)" (500 characters, with the hint "Shown only on the customer's account page.") and "Reject". An approved Rx shows "Revoke" (the reject form with the heading "Revoke this approval?"). A decision shows the cascade report ("Confirmed AAR-…", "Put on hold AAR-…", and each untouched order with its reason in words) and announces it.
  - Without `rx.decide` (an admin without a registration number) the forms are replaced by "Only a registered pharmacist can decide prescriptions." (prototype).

- [ ] **Step 1: Write the failing tests**: submitting approve without the attestation → the `ErrorSummary` lists it and no request is sent; a valid approve posts `{ decision: "approve", attested: true, rxDate: "2026-11-20", … }`; a 409 `already_reviewed` reloads and says "Another pharmacist has already decided this prescription." (awaiting owner approval); the cascade report lists the held orders; the operations role never renders this page's data (the gate's 403); `findClaims` is `[]`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/admin/rx-review.test.tsx src/components/admin/rx-queue.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS) and the full local check. **Visual** against `prescriptions.html`, `?state=rx-review-open`, `?state=rx-reject` and `?state=rx-confirm`.
- [ ] **Step 5: Commit** `feat(admin): add the prescription queue and review pages`.

  Split seam if over 400 lines: the queue page in a first PR.

### Task D18: Orders pages (PR `feat/admin-order-pages`)

**Depends on:** D14, D7.

**Files:**
- Create: `src/app/(admin)/admin/orders/page.tsx`, `src/app/(admin)/admin/orders/[number]/page.tsx`, `src/components/admin/{order-table.tsx,order-detail.tsx,order-action-form.tsx,order-detail.test.tsx,order-table.test.tsx}`.
- Modify: `admin.css` (any remaining Tables and Drawer rules), `admin-copy.ts`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: D7 routes and types; D1 `staffActions`, `STAFF_CANCEL_REASONS`, `ShipInput` (client-side validation mirrors it; the server stays the authority); `Rupees`.
- Produces:
  - `/admin/orders`: filters Status, Payment (All, Online, COD) and Queue, the search box for an exact order number, and the prototype table (Order, Customer, Items, Total, Payment, Rx, Status, Age).
  - `/admin/orders/[number]`: the timeline (history with actor and reason in words), items, totals, payment (with refund state and block reason in words), address, shipment, cancel, return, and **only the actions `order.actions` lists**. Ship has "Courier" (a datalist of Delhivery, Blue Dart, DTDC, India Post and Ekart; free text allowed), "AWB" and "Tracking link (https)". Deliver on COD asks "Cash collected?" (yes or no). Cancel has the reasons and "Note (optional)" and shows the refund outcome ("Refund requested", "Refunded", "Refund will be retried automatically", "Refund blocked: needs staff"; awaiting owner approval). Hold has the one reason "Prescription query". A 409 `stale` reloads the order and says "This order changed while you were looking at it. Check it and try again." (awaiting owner approval). Every action sends `expectedRev`.

- [ ] **Step 1: Write the failing tests**: a packed order shows only Ship and Hold; the ship form refuses "O'Neil" client-side and sends `awb` as typed (the server normalises); a `stale` answer re-renders with the new status; a COD deliver sends `cashCollected`; a pharmacist sees the detail without action buttons; `findClaims` is `[]`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/admin/order-detail.test.tsx src/components/admin/order-table.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS) and the full local check. **Visual** against `orders.html` and `?state=order-drawer-ship`.
- [ ] **Step 5: Commit** `feat(admin): add the orders list and order detail with staff actions`.

  Split seam if over 400 lines: the table page in a first PR.

### Task D19: Staff queues page (PR `feat/admin-queue-pages`)

**Depends on:** D8, D9, D18.

**Files:**
- Create: `src/app/(admin)/admin/queues/page.tsx`, `src/components/admin/{queues.tsx,mismatch-resolve.tsx,return-form.tsx,queues.test.tsx,return-form.test.tsx}`.
- Modify: `src/components/admin/order-detail.tsx` (the return form and the blocked-refund and check-blocked actions appear on the detail when applicable), `admin-copy.ts`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: D8 and D9 routes; D7 `queue` filters.
- Produces: `/admin/queues` with sections (anchors) **Payment mismatches** (each row: order, payment id, reason in words: "Paid against another order", "Different amount", "Partly refunded", "Second payment on this order"; actions "I refunded it in Razorpay" and, for admins, "No refund needed" with a reason), **Payment checks blocked** ("Check again", "Cancel unpaid"), **Refunds blocked** (reason in words, with "Retry refund" for `rejected` and `payments_disabled` and "Mark refunded" with the Razorpay refund id for `already_refunded` and `amount_mismatch`), **COD to collect** ("Mark COD collected"), and **Returns** (open returns: "Approve and refund" or "Approve (COD, refund outside the app)", and "Reject"). Each answer is announced, and a `not_refunded_at_gateway` answer says "Razorpay does not show this payment as refunded yet." (awaiting owner approval). The return form on a delivered order (reason, "When did the customer report it?" as a date and time in IST, and an optional note) shows the 48-hour deadline computed from the delivery.

- [ ] **Step 1: Write the failing tests**: each section renders its rows from mocks; "No refund needed" is absent for operations; "Retry refund" is absent for `already_refunded`; the return form refuses a time after the 48-hour deadline client-side and sends an ISO instant for an IST input (`2026-11-30T10:00` IST → `2026-11-30T04:30:00.000Z`); `findClaims` is `[]`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/admin/queues.test.tsx src/components/admin/return-form.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS) and the full local check. **Visual**: no prototype state exists; follow the prototype's table and drawer patterns and attach screenshots at 1440 and 390.
- [ ] **Step 5: Commit** `feat(admin): add the staff queues page and the return form`.

### Task D20: Products pages (PR `feat/admin-product-pages`)

**Depends on:** D14, D10, D11, D12.

**Files:**
- Create: `src/app/(admin)/admin/products/page.tsx`, `src/components/admin/{product-table.tsx,product-edit.tsx,product-photos.tsx,product-create.tsx,category-edit.tsx,product-edit.test.tsx,product-photos.test.tsx}`.
- Modify: `admin-copy.ts`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: D10–D12 routes; `sellingPricePaise`, `percentOff` (allowlisted pure pricing); D1 `mrpNeedsConfirm`.
- Produces: the prototype products table (Photo, Product, Composition, Pack, MRP, Selling price, Therapy area, Photo, Active), filters Therapy area, Status and **"Needs photo swap"**, and "Add product". The edit drawer has the fields, the MRP input with the live preview "Selling price ₹X (MRP − ₹20)" computed by `sellingPricePaise`, a confirm dialog when `mrpNeedsConfirm` ("Change MRP from ₹A to ₹B? That is more than 25%."), a confirm dialog on deactivation ("Hide <name> from the store?"), and `stale` handling. Photos: upload one or more photos and an optional cutout, reorder, choose `imageSource` ("Aarvion pack", "Win2Age pack", "Unbranded", "Placeholder"), then Save. The category editor sits in a side panel. Prototype copy is verbatim ("Selling price is always MRP minus ₹20 and is never stored. MRP edits are written to the audit trail.").

- [ ] **Step 1: Write the failing tests**: typing MRP 650 shows "₹630"; 900 from 630 opens the confirm and sends `confirmLargeMrpChange: true` only after "Change MRP"; "Needs photo swap" lists the Win2Age rows from a mock; a 5 MiB file is refused before upload; UI code never contains `- 2000` (`src/lib/price-source.test.ts` stays green); `findClaims` is `[]`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/admin/product-edit.test.tsx src/components/admin/product-photos.test.tsx && pnpm exec vitest run --project unit src/lib/price-source.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS) and the full local check. **Visual** against `products.html` and `?state=product-edit-invalid-mrp`.
- [ ] **Step 5: Commit** `feat(admin): add the products pages with MRP preview and photo swap`.

  Split seam if over 400 lines: photos and create in a second PR.

### Task D21: Staff, audit trail and notifications pages (PR `feat/admin-staff-pages`)

**Depends on:** D14, D3, D13.

**Files:**
- Create: `src/server/admin/audit-view.ts`, `src/app/api/admin/staff/route.ts`, `src/app/api/admin/audit/route.ts`, `tests/int/admin-audit-view.test.ts`, `src/app/(admin)/admin/staff/page.tsx`, `src/components/admin/{staff-page.tsx,audit-table.tsx,notifications-panel.tsx,staff-page.test.tsx}`.
- Modify: `src/components/admin/order-detail.tsx` (a "Messages" panel per order) and `queues.tsx` (a **Dead notifications** section), `admin-copy.ts`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: D3 `listStaff`; D13 routes; `audit_logs` indexes from D2.
- Produces:
  - `AuditFilter = z.strictObject({ action: z.enum(AUDIT_ACTIONS).optional(), targetType: z.enum(["order", "prescription", "product", "category", "user", "notification"]).optional(), targetId: z.string().max(64).optional(), before: z.iso.datetime().optional() })`; `listAudit(f): Promise<{ rows: { at; action; actor: { name: string | null; role: string } | "system"; target: { type; id; label: string | null }; meta } []; next }>` (50 a page, newest first; `label` is an order number or a product slug, never a person's name). `AUDIT_ACTIONS` comes from `audit.ts` (Task D2).
  - `GET /api/admin/staff` and `GET /api/admin/audit` (cap `staff.read` and `audit.read`, admin only).
  - `/admin/staff`: the read-only staff table (Name, Role, Registration no., Status, Last sign-in; no mobile column, per the DPDP minimisation) with the prototype's line "Read only here. Roles are granted from the command line by an admin, and every change is written to the audit trail.", plus the audit trail table (When, Who, What, Record) with a filter and "Append-only. Entries cannot be edited or removed here."
  - The order detail's "Messages" panel and the queues' "Dead notifications" section: rows from D13, with "Resend" and, for an unknown-outcome SMS, the confirmation checkbox.

- [ ] **Step 1: Write the failing tests**: `admin-audit-view.test.ts` → filtering by `targetId` of an order lists its `order.status`, `order.view` and `refund.*` rows newest first; operations → 403; the JSON has no phone or email. `staff-page.test.tsx` → no mobile column; the audit filter sends `action`; a resend of an `outcome_unknown` SMS is disabled until the box is ticked.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/admin-audit-view.test.ts && pnpm exec vitest run --project ui src/components/admin/staff-page.test.tsx`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS) and the full local check. **Visual** against `staff.html`.
- [ ] **Step 5: Commit** `feat(admin): add the staff and audit trail page and the message panels`.

  Split seam if over 400 lines: the audit API in a first PR.

### Task D22: Admin end-to-end tests (PR `test/e2e-admin`)

**Depends on:** D15–D21; O20 (the checkout e2e flow).

**Files:**
- Create: `e2e/admin.spec.ts`, `e2e/helpers/staff.ts` (grants a role through `pnpm staff` against the e2e database before the server starts, and signs in through `/login` with the dev outbox).
- Modify: `playwright.config.ts` (global setup grants an admin, a pharmacist with a registration number, and an operations user with fixed test emails), `docs/dev/testing.md`, `CHANGELOG.md`.

- [ ] **Step 1: Write the tests** (the master plan's manual script, automated; fresh customer per run with its own `x-real-ip`; `collectConsoleErrors` empty):
  1. A customer places a COD order with an uploaded Rx. The pharmacist signs in at `/login?next=/admin`, opens the oldest Rx, sees the image, approves with the attestation, and the cascade report says "Confirmed AAR-…". Operations packs, ships with "Delhivery" and AWB "2874 5510 3321", and delivers with "Cash collected: yes". The customer's order page shows "Delivered".
  2. A prepaid order (preview flag) is paid on the fake page. The pharmacist rejects the Rx ("unreadable") → the customer's order page shows on hold. Operations cancels with "prescription_not_approved" → the order page shows "Refund in progress" or "Refunded".
  3. An admin edits `hyloage`'s MRP from ₹425 to ₹435; the product page shows ₹415 after a reload. The "Needs photo swap" filter lists `hyloage`.
  4. An operations user opening `/admin/prescriptions` sees no prescription data, and `GET /api/admin/prescriptions` answers 403.
  5. `GET /admin` has `X-Robots-Tag: noindex, nofollow`, and the page's `<meta name="robots">` says `noindex`.
- [ ] **Step 2: Run** `pnpm test:e2e e2e/admin.spec.ts e2e/admin-viewer.spec.ts e2e/budgets.spec.ts` on the seeded e2e database. Expected: PASS (they pin behaviour built in D1–D21; a failure is a bug to fix in this PR, test first).
- [ ] **Step 3: Commit** `test(e2e): cover the pharmacist, operations and admin paths`.

### Task D23: Invoices and GST (PR `feat/order-invoices`; blocked on owner action 8)

**Depends on:** D22; **owner action 8** answered in `docs/decisions/rulings.md` (issuer, GSTIN, HSN code and GST rate per product, the invoice number series, the invoice's legal name and address). Do not start before then. If the owner says a dispensing partner issues invoices, close this task with a ruling and move §5.6's invoice line to that partner's process.

**Files (planned, to be confirmed by a short plan amendment when the owner answers):**
- Create: `src/server/invoices/{tax.ts,tax.test.ts,invoices.ts,render.ts}`, `src/app/api/orders/[number]/invoice/route.ts`, `src/app/api/admin/orders/[number]/invoice/route.ts`, `tests/int/invoices.test.ts`.
- Modify: `src/server/catalogue/schema.ts` (`hsn: ^\d{4,8}$`, `gstRatePercent: 0 | 5 | 12 | 18`, both nullable until set), D10's edit form and body, `src/config/site.ts` (GSTIN), `src/components/orders/order-detail.tsx` ("Download invoice" once delivered), `CHANGELOG.md`.

**Interfaces (planned):**
- `taxBreakup(line: { unitPaise: number; qty: number; gstRatePercent: number }): { taxablePaise: number; taxPaise: number }` (prices are tax-inclusive: `taxable = round(unit × qty × 100 / (100 + rate))`, tax = the rest; CGST and SGST split for Delhi deliveries, IGST otherwise, decided by the address state).
- `issueInvoice(orderId, now)`: on `delivered`, an `invoices` document with a gapless number from a counter in the same transaction as an `invoice.issue` audit row; the PDF is rendered by `pdf-lib` (already a server dependency) on request, never stored with personal data beyond the order snapshot.
- Customer route: the owner's order only, delivered only, 404 otherwise. Staff route: cap `orders.read`.

- [ ] **Step 1:** Write the owner's answers into a plan amendment and a ruling, then the failing tests (tax arithmetic against hand-computed values for each rate, a gapless number under 10 parallel deliveries, the 404 cases).
- [ ] **Steps 2–5:** as every task: run (FAIL), implement, run (PASS) and the full local check, commit `feat(orders): issue GST invoices for delivered orders`.

### Task D24: Phase D finish-review gate (PR `fix/d-finish-review`)

**Files:** whatever the review finds. Also `docs/decisions/phase-d-ledger.md` (the execution ledger persisted, redacted), `docs/decisions/rulings.md` (provisional rulings the owner confirmed or changed), `docs/handoff.md` (Current state; owner actions: grant the first admin on each database, pharmacist registration numbers; the viewer's Safari check), `CHANGELOG.md`.

- [ ] **Step 1:** A fresh reviewer (most capable model) reads `<D1 base>..main` against this plan and `docs/requirements.md` §6, with Review Focus 1–5 as the checklist. It also checks:
  - every `/api/admin/**` handler: `requireStaff` with the right capability, Origin and `limitStaff` on mutations, `no-store`, `await connection()`;
  - every `orders` write: through a store function, with `rev` bumped;
  - every staff write: audited in its transaction;
  - every `console.*` in `src/server/admin`: ids and error names only;
  - the viewer's frame attributes and CSP;
  - that no admin module is reachable from the store, with the budgets unchanged.
- [ ] **Step 2:** VISUAL at 1440 and 390 for every admin page against the prototype, also under reduced motion and with a screen reader's reading order for the Rx review form.
- [ ] **Step 3:** Fix findings test-first, one commit each; keep the PR at or under 400 lines, or split it.
- [ ] **Step 4:** Run the full local check and, on a Preview, the master plan's manual script end to end with real staff accounts granted by `pnpm staff` (results in the PR body).
- [ ] **Step 5: Commit** `fix(admin): apply the phase D finish-review fixes`.

## After this plan

- **H:** the site CSP must allow `frame-src 'self'` on `/admin/**` and keep the `/admin-viewer/` headers; the H4 gate refuses a production database with no active admin (a startup warning, not a hard stop); log redaction covers AWB-like and `rfnd_`/`pay_` ids only as ids.
- **P1:** account deletion keeps orders and audit rows the law requires (retention ruling) and removes `staff` profile fields for a deleted staff user; data export includes returns.
- **N:** if D8 merged before N9, N9 adds `enqueueRefunded` to `setRefundedExternally` (recorded in D8's PR).
- **Owner:** grant the first admin on each database (`docs/dev/runbooks/manage-staff.md`); pharmacist names and registration numbers; answer owner action 8 (invoices); confirm the viewer ruling (scripts in an opaque-origin frame) and the CLI-only role management.
