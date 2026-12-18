# Remaining work: order, grouping and lanes (2026-12-14)

> **For agentic workers:** this file re-orders the tasks that are still open in the five phase plans
> (`2026-11-28-phase-o-orders-payments.md`, `2026-11-28-phase-n-notifications.md`,
> `2026-11-30-phase-d-admin.md`, `2026-11-30-phase-h-hardening.md`, `2026-11-30-phase-p-account.md`).
> The task text, files, interfaces and tests stay in those plans; this file only decides which tasks
> share a PR and in what order they run. Each phase's execution ledger records what is done.

## Rules

- **PR size:** `pnpm pr-size` fails a PR over **1000 changed lines** (same exclusions as before; docs
  count). 1000 is a ceiling, not a target: PRs aim for a median of about 800. Two tasks share a PR only
  when they naturally belong in one change (same surface, reviewed together); nothing is padded to reach
  a size. A task splits only when it passes 1000, and the split is planned before the implementer starts,
  not after.
- **Lanes:** at most three implementers run at once, one per lane. A lane owns a set of shared files
  (the admin lane owns `src/styles/admin.css` and `admin-copy.ts`; the store lane owns the account and
  order surfaces), so two implementers never edit the same files. Work in a lane is serial.
- **Life cycle of every PR:** brief → implementer (Sonnet, own worktree, test first) → PR with CI green
  → task review (Opus, spec + quality) → fix round on the same branch, resuming the same implementer →
  scoped re-review (Opus) of the fix diff → merge → ledger line. A fix that touches only CHANGELOG or
  doc wording may be checked by the controller instead of a re-review; any code change gets a re-review.

## Open on 2026-12-14 (finishing first)

| Lane | PRs |
|---|---|
| Store | O18 part D (the order page's actions) |
| Admin | D11/D12: claims list and catalogue guards; D11 part B (upload); D12 (add a product). D11 B and D12 share one PR if they fit in 1000 together. |
| Platform | H14 (#418, security round 2); H9: #417 (requests), erase library, erase CLI |

## Order from here

| # | Store lane | Admin lane | Platform lane |
|---|---|---|---|
| 1 | O19 + N10 (order list; restore the "We'll text and email you" copy) | D16 sandboxed PDF viewer | D8 payment and refund queues |
| 2 | P5 account shell and Sign out (needs O19; builds H6's sign-out, P ruling R1) | D17 prescription queue and review pages | D9 returns (also: open returns block an erase, from H9 review) |
| 3 | P6 + P7 profile section: page, name, add or change a phone or email (P ruling R11) | D18 orders pages | H10 retention (needs H9) |
| 4 | P8 addresses section | D15 dashboard | H12 image re-encode queue and parked minors |
| 5 | P9 privacy section, whole (needs H9; P ruling R9's a/b split is no longer needed) | D20 products pages (needs D11, D12) | H5 production runbook, smoke script, launch checklist |
| 6 | O20 + N11 (checkout, order and notification e2e) | D19 staff queues page (needs D8, D9, D18) | — |
| 7 | P11 account e2e | D21 staff, audit trail and notifications pages | — |
| 8 | H15 budget recovery (needs O19, N10, D14) | D22 admin e2e (needs O20) | — |

Merged pairs, and why each is one change: O19 + N10 are both customer order surfaces and N10's copy
appears on them; P6 + P7 are the one profile section; O20 + N11 are one Playwright journey (place an
order, then read the notifications it sent). Everything else is its own PR. **H6 is struck** (H
preflight R2): P5 builds the Sign out action, under the account rail.

## Gates (whole-phase reviews, Opus, then one fix-wave PR each)

- **O21 + N12** after O20 + N11: one review of Phases O and N together (they share the order and outbox
  code).
- **D24** after D22. **P12** after P11. **H16** last, after every other gate.

## Added by the owner (2026-12-17)

### C1: catalogue from the owner's product list

The owner's product list (51 products, 8 therapy segments, MRPs) and 31 Aarvion pack photos replace
the doctor-card catalogue. **Owner, 2026-12-17 (replaces "listed = has a photo"):** all 51 are
listed; the 19 without a photo show one shared, neutral Aarvion placeholder pack
(`imageSource: "placeholder"`, "Needs photo swap") until their photo arrives; Bemptor-180 (not in
the list) becomes inactive. MRPs follow the list. Gastroenterology, Orthopaedics and Urology go
live. Existing databases get the changes through `pnpm catalogue:migrate`. Three PRs: groundwork
and the migration engine (#490), data and photos, then the migration and docs. Done when: the active set and MRPs match the
list, every active product has a photo or the placeholder, and `docs/catalogue.md` and
`docs/missing-products.md` list what is waiting and the rows that disagree with their photo
(MUCOHELP pack, QCERIN-50 form).

### B1: bulk-order enquiry form

A page where a clinic, hospital, pharmacy or other buyer asks for a bulk order. Fields: name, phone
number, email and a request text box (all required). Defaults below are the controller's; the owner
confirms the ones marked **owner**.

- Page `/bulk-orders` (store shell), linked from the footer and from each product page ("Buying in
  bulk?"); `?product=<slug>` pre-fills the request with the product name.
- Validation shared by client and server (one zod schema): name 2–80 characters; phone an Indian
  mobile (10 digits, `+91` optional); email; request 10–2000 characters (line breaks allowed, other
  control and invisible characters refused, like `plainText`). A DPDP notice under the button says what
  the details are used for and links the privacy page. No marketing opt-in on this form.
- `POST /api/enquiries/bulk`: Origin check, the shared schema, a hidden honeypot field (no CAPTCHA),
  rate limits per IP and per phone, `no-store`. Stores `{ kind: "bulk", name, phone, email, request,
  productSlug?, status: "new", createdAt }` in a new `enquiries` collection with a TTL (**owner**:
  retention, default 180 days); added to the privacy inventory (export and erase rules) and the index
  register.
- Notifies the owner through the notifications outbox: an email to a configured address
  (**owner**: which inbox; env `ENQUIRY_INBOX`), never with the request text in a log line. An
  acknowledgement email to the buyer is off by default (**owner**).
- Staff admin: an "Enquiries" list (new nav item; `enquiries.read` for admin and operations) with
  "Mark handled"; reads write an audit row.
- Tests: schema unit tests, route int tests (limits, honeypot, Origin, storage, outbox, no personal
  data in logs), an e2e that submits the form, axe on the page at 390 and 1440.
- New copy goes to `docs/owner/copy-approvals.md` (**owner**).
- Lanes: the form and route run in the store lane after the P12 fix wave; the admin list runs in the
  admin lane after D22. Two PRs, each at most 1000 changed lines.

## Waiting on the owner

- **D23** invoices and GST: issuer, GSTIN, HSN code and GST rate per product (owner action 8).
- **H17** first production deploy: gates G1–G5, G7–G11 and G13.
- **H14 live run:** gates G3 and G4, and the `lighthouse` Environment (default branch only) holding
  `LHCI_BYPASS_SECRET`.
- Copy approvals in `docs/owner/copy-approvals.md`, including the therapeutic-claims list.
