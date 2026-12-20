# Final pass, 2026-12-19: security review, vision testing, owner decisions and the open work

The record of the 2026-12-19 final pass. **All of it is built and merged**; the owner's open items are in
[handoff.md](../handoff.md), which is the resume point.

## Merged on 2026-12-19

| PR | What |
|---|---|
| #528 | Home rails showed an empty foil sliver in Safari and Firefox (pockets are inline-size containers inside a fit-content strip); fixed with `min-width: var(--pw)`; `e2e/rails-layout.spec.ts` runs in Chromium, Firefox and WebKit |
| #529 | `pnpm audit --prod` clean: overrides pin cross-spawn ^7.1.2 and zod ^4.6.7 under the Vercel SDK's OIDC helper |
| #530 | Only the owner's products and photos: the Eye care banner shows Hyloage, Hyloage-PG and Sysnet Ultra (drawn solid like the Sacuwin banner), the Eye tile uses them, Caftop and Oloage-KT moved to the placeholder pack (migration `catalogue-owner-photos-2026-12-19`), the Win2Age FAQ item and footer link removed, phone tile band layout |
| #532, #541 | PR A: sign-in, account, checkout and order pages (list below); the sign-in API moved out of the first load |
| #533, #542, #546 | PR B: storefront and phone layout; `OPTIONS` on admin assets answers 405; contrast of the bulk form's Send button |
| #534 | PR C: staff admin |
| #535 | D5: banner and foil provenance out of `public/` |
| #536, #540, #544 | D1: legal details, policies and retention; the enquiry acknowledgement email; prescriptions never reviewed expire after 180 days |
| #537, #538, #539, #543, #547 | D4: an admin decides prescriptions; a rejection cancels and refunds at once; held-order wording |
| #545, #548, #549, #552 | D2: 30% off MRP, packs of at least 30 tablets, and the review's fixes |
| #550 | D3: a further 10% off for paying online |
| #551 | Four manufacturers and four settled list-or-photo questions, from 1mg's Aarvion listing |
| #553, #554, #555 | Fixes from the final check (below) |

## Security review (whole codebase, main at 0504ce99)

Five reviewers, one area each, method of Claude Code's `/security-review` (high-confidence, exploitable
issues only, traced from attacker input to sink): sign-in and staff access; money, cart, checkout,
orders and crons; prescriptions and file upload/serving; personal data, IDOR and privacy; web
platform, configuration and client side. **Result: 0 high, 0 medium, 0 low.** Checked and clean,
among others: OTP generation/limits/enumeration, session cookies and revocation, `next=` redirects,
Origin checks on every state-changing route, capability checks on all 29 admin routes, server-side
pricing and limits, Razorpay signature checks plus re-fetch of the payment, refunds once and in
full, `/dev/*` and the fake gateway 404 in production, CRON_SECRET constant-time checks, Blob
token scope and file ownership, the sandboxed Rx viewer, schema validation before every query,
escaped email templates, `no-store` on personal API responses, XSS sinks, the CSP, the production
gate, CI workflows. The dependency audit's 1 critical and 3 high advisories (all under
`@vercel/oidc`, never on request input) were cleared by #529; dev-only advisories remain in
mongodb-memory-server's driver (pinned `~7.5.0`), ESLint's minimatch and Lighthouse CI's glob.
Notes below the bar: the held branch `fix/admin-csp-single-header` (merge only if a Preview shows two
CSP headers on `/admin`); a Preview with `ALLOW_MOCKS_IN_PROD_BUILD=1` must never point at the
production database under another name; one known lockout (10 failed codes a day locks an identifier
for 24 h, F11) is accepted.

**Second pass, the same day (everything merged after 0504ce99 up to #553, and #554):** one reviewer, the
same rules. **Result: 0 high, 0 medium.** Traced: the sale-unit price and the online discount, payment
and refund around a rejected prescription, the single admin role on all 27 admin route files, the decision
cascade, the enquiry acknowledgement email, customer order views, and the retention jobs. Both passes
read code; neither ran the `/security-review` command end to end, and neither could check the live
Razorpay, Resend, MSG91, Vercel or Atlas set-up.

## Vision testing (production builds, WebKit first because the owner uses Safari)

Four testers drove the site with Playwright in WebKit (desktop 1440 and iPhone 14), Chromium and
Firefox, looked at every screenshot and reported: V1 guest shopping (home, banners, tiles, rails,
categories, product pages, search, cart, 404, legal) — 8 minor, all prices correct; V2 customer
sign-in, prescriptions, checkout, online and COD payment, orders, account — 1 major, 13 minor;
V3 staff admin (pharmacist, operations, admin) — 1 major, 14 minor; V4 bulk-order form and a phone
layout sweep at 360/375/390 px and landscape, keyboard pass — 12 minor.

Not bugs (test-environment artifacts): WebKit refuses the `Secure` `__Host-` session cookie on plain
`http://localhost` (sign-in looks done but does not stick; use Chromium or HTTPS locally); every
local client reads as IP "unknown", so testers share one OTP/enquiry rate limit; order SMS/email
stay "Waiting" locally until something calls `GET /api/cron/notify` with `Authorization: Bearer
$CRON_SECRET` (Vercel runs it every minute); the PDF viewer failing in Chromium happened only
because a tester added an `x-real-ip` header to every request, which forces a CORS preflight
(a clean session draws the PDF); broken Caftop/Oloage-KT images came from an old build reading a
migrated database.

## Final check (the finished build, WebKit and Chromium)

Three testers on a production build with online payment on (fake gateway). **0 blockers.**

- **Prices and checkout:** all 51 products right on the card, product page and cart against figures worked
  out from the MRPs; no way found to get the online discount on a cash order; the order page tells the
  truth after failed, replaced and cancelled payments. Found: quick taps lost on the way to checkout on
  a slow connection, and the pack size cut off in phone search (both #553).
- **Staff and prescriptions:** approve, reject, revoke, hold, pack, ship, deliver, cash, returns and
  out of stock, with double clicks and two tabs: one outcome, one refund, the right messages. Found:
  nine small wording and layout faults (#554).
- **Legal, enquiry, phones:** 76 pages at five widths, none wider than the screen; every figure in the terms
  and privacy pages backed by the code except the 5 to 7 working days for refunds, which is the
  gateway's. Found: pages reading two different switches for online payment, and small copy and layout
  faults (#554).
- Found while fixing: the category bar made store pages scroll sideways between 881 and 1060 px, widths
  the sweep had not measured (#555).
- While merging, CI caught a tap on the home rails' "View all" being lost as the arrows appeared (#553).

After #553 the lost-pack case was repeated 16 times in both engines with saves delayed up to 1.5 s: all 3
packs reached checkout every time, and a failed save kept the customer in the cart with a message.
Not covered: the real Razorpay window, real SMS and email, and a physical iPhone.

## The work list (all done)

### 1. Three fix PRs from the vision testing (done: #532, #533, #534)

**PR A — `fix/account-checkout-polish` (customer sign-in, account, checkout, order pages):**
1. MAJOR: after signing in on `/login` the header still says "Sign in" until a reload (the dialog
   path updates it, the page path does not); add an e2e check that the header shows the account
   right after the `/login` flow. Reproduced on a production build in clean Chromium.
2. A signed-in customer's cart reads as empty for about 3 s on each full load (product page shows
   "Add to cart" for an item already in the cart); load the cart early and show a neutral pending
   state; keep the JS budgets.
3. A failed online payment is never named; say it failed and, only when true, that no money was taken.
4. A packed order shows no Cancel and does not say why.
5. Rx upload form keeps its error summary and field errors after the fields are fixed.
6. At the 20-pack order limit the product page "+" gives the 10-pack reason.
7. Signed-out `/account` still shows the account menu with "Sign out".
8. Signing back in within 30 s of signing out says a code was sent when none was.
9. iPhone: toasts cover sheet/form primary buttons.
10. iPhone account tabs: the current tab can sit off screen.
11. Footer "Pay with: Cash on delivery" disagrees with checkout offering online payment; read one switch.
12. "They're checking that your prescription covers each medicine." has no subject.
13. An uncaught WebKit page error on `/account/prescriptions` (seen once).
14. Guest opening `/checkout` sees an odd "In" image and a 401 console error.
15. Customer side of the COD label: a delivered COD order with cash recorded must read as paid in cash.

**PR B — `fix/storefront-phone-polish` (home, search, product page, cart drawer, phone layout):**
1. Eye care tile packs clipped (~7 px right, ~6 px bottom) at 360/375/390 px; balance all tiles at
   360-430 px (`src/styles/bento.css` phone band).
2. Half-width tiles cut their product lists to two lines despite space.
3. Phones: the active category chip sits off screen.
4. Search always shows strength chips 50/100/200; show only relevant ones, labelled, or none.
5. One-letter brand typos find nothing ("sacuwn", "hyloge"); add a small deterministic fallback.
6. iPhone search panel narrower than the screen.
7. A bad product slug's 404 carries the home title.
8. Product gallery: no selected thumbnail, page jumps on click, no way to enlarge (enlarge if it fits).
9. iPhone cart: the sticky total/checkout bar is see-through and covers the page end.
10. Bulk-order form not prefilled for a signed-in customer.
11. "Buying in bulk?" and "Back to the shop" do not look like links.
12. Phone header has no "Upload prescription" (add a compact button unless DESIGN.md omits it on purpose).
13. Skip link does not move focus; faint search focus ring; iPhone landscape header takes a third of
    the screen; small tap targets on rail product names; console errors on a normal sign-in.
14. `OPTIONS /admin-viewer/viewer.mjs` answers 500 (other paths 405).
15. DESIGN.md: the eye scene packs are no longer relit/softened; document the phone tile band.

**PR C — `fix/admin-polish` (staff admin):**
1. MAJOR: a delivered COD order with `payment.codCollectedAt` set still shows "COD · Unpaid" in the
   staff list and order page (`payment.status` stays "pending" by design; fix the label).
2. Admin tables cut off right-hand columns with no scroll cue.
3. Audit trail "Record id" filter does nothing without "Record type".
4. Audit details show raw internal keys.
5. Orders search placeholder uses the wrong number format (AAR-YYMM-NNNNN).
6. "Reason: Prescription query" shows under Next steps on every order.
7. Pharmacist sees "cancelled and refunded" on an unpaid COD order; refund wording says money is already back.
8. "Note sent" vs help text saying the note shows only on the account page.
9. Emails are queued for phone-only customers (no address); do not queue them.
10. Smaller: "Customer" vs patient label, no search on Admin Products, AWB visibility, admin console
    errors, pharmacist dashboard layout polish.

### 2. The owner's decisions (done)

The decisions themselves are in [handoff.md](../handoff.md), "Owner decisions, 2026-12-19".

- **D1 Legal details and policies (built):** show the drug licence number, GSTIN and customer care (email,
  phone, 9 AM to 5 PM) from the owner's answers; remove the pharmacist, grievance officer and
  registered business name/address from the site and from the production gate's required fields;
  privacy policy: personal data kept up to 6 months, longer only where a law requires (for example
  tax records), storage named (MongoDB Atlas Mumbai, Vercel Blob in India, email/SMS providers,
  Razorpay); terms: governing law India, courts at Delhi, a liability clause drafted from comparable
  Indian online pharmacies; bump `POLICY_VERSION`. Bulk enquiries: send the buyer an
  acknowledgement email; keep enquiries 6 months (180 days, unchanged).
- **D2 Pricing and the 30-tablet sale unit:** remove "MRP less ₹20" everywhere; selling price = MRP
  minus 30% (integer paise; state the rounding rule and never exceed 70% of MRP), shown on the product
  page and applied in the cart, checkout and order; the minimum sellable quantity is 30 tablets or
  capsules: a strip of n sells in units of ceil(30 / n) strips (15 → 2, 10 → 3, 14 → 3, 7 → 5);
  bottles, tubes and other packs sell from 1; the product page shows the price of that unit ("3 strips
  of 10 tablets, 30 tablets") with the discount; the cart and the server enforce the unit; the per-medicine
  and per-order limits count units; a catalogue migration for existing databases; update the four
  places that state the price rule (home note, category band, category meta, terms) and JSON-LD.
- **D3 Prepaid discount and delivery:** an extra 10% off the order for prepaid (online) payment,
  shown at checkout before paying and on the order, emails and Razorpay amount; delivery is free on
  every order. Refunds stay full (the amount paid).
- **D4 Prescriptions and roles:** a rejected prescription on an order that is on hold cancels the
  order at once (refund if paid) instead of waiting 7 days; one admin role with full access: an admin
  can approve or reject prescriptions without a registration number on file (pharmacist and
  operations roles stay available but are optional).
- **D5 Banner provenance (built):** move `public/banners/*.webp.json` (and `public/foil` sidecars if the same
  rule applies) to a non-public folder (for example `assets/banners/provenance/`), update the composite
  script, `scripts/public-provenance.test.ts` and the docs.
- **D6 Re-check** the merged build in WebKit (desktop and iPhone) and Chromium for every flow D1-D5 touched.
- **D7 Final docs pass:** handoff "Current state", rows and "What is next"; CHANGELOG; PRODUCT.md,
  DESIGN.md, AGENTS.md where pricing and roles changed.

### 3. Pending on the owner

The open rows of [handoff.md](../handoff.md#open-owner-actions-and-blockers) are the one list.
