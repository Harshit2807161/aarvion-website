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

## Waiting on the owner

- **D23** invoices and GST: issuer, GSTIN, HSN code and GST rate per product (owner action 8).
- **H17** first production deploy: gates G1–G5, G7–G11 and G13.
- **H14 live run:** gates G3 and G4, and the `lighthouse` Environment (default branch only) holding
  `LHCI_BYPASS_SECRET`.
- Copy approvals in `docs/owner/copy-approvals.md`, including the therapeutic-claims list.
