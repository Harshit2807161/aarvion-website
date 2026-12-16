<!-- Persisted from the Phase O execution ledger (.superpowers/sdd/2026-11-28-phase-o-orders-payments/progress.md) on 2026-12-16 by the O21 finish-review fix wave. Verbatim except for redactions for the public repo: local paths and worktree names became [worktree] and agent ids were dropped. The rulings in it that bind later work are also in docs/decisions/rulings.md. -->

# SDD ledger — plan: docs/superpowers/plans/2026-11-28-phase-o-orders-payments.md
Spec: docs/requirements.md (no separate spec; rulings provisional).
Model split (owner-approved 2026-11-29): Sonnet O1 O3 O4 O5 O7 O8 O11 O14–O19 O20; Opus O2 O6 O9 O10 O12 O13 + their reviews; O21 Opus.
Wave 1 (parallel, disjoint files): O1 (wt-o1), O3 (wt-o3), O4 (wt-o4), all Sonnet.
O1: #264 (A) + local 39c7a84 (B). #261 superseded/closed. Review (opus).
O1 review: ✅ spec, 1I (table-driven tests), 6M → fix. O4: #265 (A) + local 1c6bad4 (B); stray remote branch feat/payment-gateway-contract (no PR) — delete needs owner OK.
O3: #267 (A) + local 45f658b (B); #263 superseded/closed. Review (sonnet).
O4 review: ✅ A+B together, 3I (A untested logic/deleted test; B weak contract; B no changelog), 7M. Ruling: A and B merge back to back after B fixes. PAYMENTS_PROVIDER=none → O5.
#264 (O1 A, table-driven 168-cell tests) MERGED.
O3 review: ✅ approved w/ notes, 1I (B: refresh headers missing on 4xx/429/500), 6M. A #267 merging.
#265 (O4 A) MERGED; B back-to-back with scoped re-review.
Task O1: complete (#264 #269). Stray remote branches: feat/order-rules-b, feat/payment-gateway-contract (delete needs owner OK).
O2 dispatched (opus, [worktree]). New worktrees now live under aarvion/.worktrees (git-excluded) per owner's one-folder request.
Task O3: complete (#267 #270). Parked M2 (201 re-read), M4 (deleted user → address_limit): harmless.
O4 #271 re-review: 2I (skip flags let adapter fake pass; import-time env read). Fix round 2. Carry → O5: known-answer test vs Razorpay signature format; use payments isPaid.
Task O4: complete (#265 #271). O5 next (sonnet) with carries: known-answer Razorpay signature test; harness produces all 4 payment cases; PAYMENTS_PROVIDER=none.
O2: A #272 + local B e9c8b22, C f782978. Rulings: explicit rev field ($inc, match {_id,status,rev}); Rx snapshot read inside txn; caller set allowlist per event (payment.status only on payment_captured). Then opus review of A–C.
O5: #273 (A, none gateway+env) + local 8311404 (B, to split B1 adapter/MSW/contract/KAT, B2 deps/key refusal/docs). Review (opus, acfa8c1).
O5 review: A ✅ merge; B 3I (failed refund reused forever; MSW 404 vs real 400; split over cap), 7M. Ruling: a payment with amount_refunded>0 is not 'paid' (partial refunds can come from the Razorpay dashboard) — cost if wrong: a dashboard partial refund needs staff action.
Ruling (O2): Phase D Rx revocation must bump rev on every order attached to that rxId (via rxId_status index), so in-flight transitions conflict and re-decide — avoids a lock field on prescriptions — cost if wrong: one updateMany in D's revoke path.
O2 review: ✅ spec; A,B approved; 3I (D: set values unchecked; D: payment_captured may omit/any status; C: session w/o txn). Rulings: per-event zod payload, applyTransition sets paid & builds cancel record; external session must be inTransaction else throw; test forbids order writes outside the store module (enforces rev).
#276 (O5 B1: MSW harness, amountRefundedPaise, isPaid partial-refund) MERGED.
Ruling CHANGED (O2, after security review): Rx doc joins the txn write set (conditional $inc lockRev on the read status) for Rx-dependent transitions — self-enforcing vs relying on Phase D — cost: one extra write per Rx-dependent transition. Supersedes 'D must bump order rev'.
O5 fix wave review ✅ approved, 4M. Concurrent refunds → O9 claim lock (already ruled). #277 merging.
Task O5: complete (#273 #276 #277 #279).
O2 C/D/E local (4450f73 e77b3ac a276eb2). Rulings: lock only on Rx-deciding events (confirm/pack/ship) — correct; revocation after lock serialises after commit → carry to D: revoke must put confirmed/packed orders on_hold. Text-based writers test accepted (variable collection names forbidden by convention).
O2 C–E re-review: C,E approved; D 1I (writers guard exempts whole folder → only orders.ts). Ruling: all order writes go through store functions in orders.ts. C/D/E merge back to back (C alone has old write-skew). Carry → D: revocation must hold confirmed/packed orders.
#280 (O2 C) MERGED; D/E back to back.
#281 (O2 D: Rx lock, caller txn, writers guard store-only) MERGED.
Task O2: complete (#272 #278 #280 #281 #284). Carries: O6/O10/D typed events; O9/O10 non-status writes as store functions; D revoke holds confirmed orders. Workspace moved to [worktree].
Wave 2: O6 (opus, [worktree]) + O7 (sonnet, [worktree]) parallel; RED/GREEN evidence now required in reports.
O7: #285 (views) + local 2367a20 (checkout model). Stray remote feat/order-views (no PR). Review (sonnet).
O7 review: ✅, 1I (cartRev read after pricing → mismatch window). Ruling: getCart returns the rev of the document it priced; checkout uses that — cost: touches carts.ts read path. Carry → O8: load Rx with owner filter before toOrderView. #285 merging.
Task O7: complete (#285 #286). Parked 2M (removed from pre-prune read; held no-Rx bad step keyed confirmed). Carry → O8: Rx with owner filter before toOrderView; pass onlinePaymentsEnabled().
O6: A #287 + local B 03abb02, C f048d22 cd878b8. Rulings: rate limit in O8; 409 returns fresh cart WITH rev via getCartWithRev; replayed prepaid w/o gatewayOrderId → O8/O10 call ensureGatewayOrder; int Mongo port collisions → separate small infra PR (per-worktree port offset).
Ruling (O9, after security review): never release the refund claim on an ambiguous gateway outcome (unavailable during/after POST); keep lease ≤5 min, reconcile by receipt before any new POST — cost: ambiguous refunds wait ≤5 min.
O6 review: A approved; B/C 1I (409 w/o rev → loop). Accepted: two prepaid pending orders per cart (cron cancels unpaid; capture clears only on unchanged rev); extra unpaid gateway orders harmless (only stored one handed out) — O10 /pay must pass a fresh order. #287 merging.
#288 (per-worktree int Mongo ports) MERGED.
#290 (O6 B, I1 fixed) MERGED.
O9: A #289 + local B ffde732, C 5c255c6. Rulings: mismatch → audit + payment.refund.blocked, no infinite cron retry; all refund state changes audited in-txn (refund.requested/processed/failed/mismatch); release on fetchPayment unavailable (pre-POST) OK; refund_unconfirmed left to cron.
#291 (O6 C: Rx + method checks) MERGED.
O9 restacked: A #289, B a77fef1, C 3b475d1, D 04a5934. Carry → O13: due-refund query skips blocked. Review (fresh opus).
Task O6: complete (#287 #290 #291 #292). Carries → O8: 20/h place rate limit; O8/O10: ensureGatewayOrder on prepaid replay w/o gateway order.
O9 review: 2I. Rulings: claim time from fresh getDeps().now() at claim (not request now); permanent refusals (already refunded / rejected / payments_disabled) → blocked for staff + audit, never retried; distinct 'blocked' outcome; drop unused old audit names.
#289 (O9 A + I1 fresh-clock claim) MERGED.
O8: #294 (A) + local bc3b8c5 (B). Rulings: invalid bodies count toward place limit (anti-abuse) OK; PlaceError → 409 per brief OK; GET /api/checkout unlimited per brief (H may add). Review (sonnet).
O8: #294 (A) + local c7b5132 (B). Rulings: invalid bodies count toward place limit (anti-abuse) OK; PlaceError → 409 per brief OK; GET /api/checkout unlimited per brief. Review (sonnet).
O8 review ✅ approved, 6M. #294 merging.
O9 carries → O13: due query skips blocked; poll calls releaseFailedRefund on failed. → O12: false from mark/release = not recorded yet. → O10/O11/O13: blocked final; refund_unconfirmed & busy left to cron. Ruling: not_found blocks as rejected (cannot change).
O9 C–D round 2 ✅ approved. Rulings: Razorpay 401/403 = config fault → keep claim, never block; separate refund.blocked audit action.
Task O8: complete (#294 #295).
#296 (O9 C: audit actions + mismatch block) MERGED. D/E local (m1 auth → keep lease; m2 refund.blocked).
#297 (O9 D: I2 permanent refusal blocks, auth keeps lease) MERGED.
Task O9: complete (#289 #293 #296 #297 #299).
O14: A #298 + local B (5693091 01c2057 2663af1, ~1080 lines → 3 PRs). Rulings: BUILT_PENDING carve-out OK until O17; CartLineItem readOnly OK; verify/pay client shapes checked when O10 lands. Budget +11 B.
O14 review: A approved; B 1C (sign-in button dead: no openLogin listener on checkout) 3I. Ruling C1: link to /login?next=/checkout (as rx-page). B split B1 stepper, B2 api, B3 shell/readOnly, B4a page, B4b rail/reducer. #298 merging.
O11: #300 (list/detail) + local c4d2475 (cancel/reorder, 413 → split). Review (sonnet).
O11 review ✅ approved, 1I (part 2 size → split 2a cancel / 2b reorder), 5M. #300 merging.
O10: #301 (capturePayment) + local d529a17 03bde79 bc92771. Ruling: payment.mismatch audit deduped per (orderId, paymentId) — first report only. Ops: cap concurrent implementers at 2 (load avg ~50 caused local test chaos).
O10 review: core approved; 2I (mismatch rows not deduped/no paymentId; missing rulings), 4M. Rulings: dedupe via key+partial unique index; executeRefund errors after late commit never 500; late payment.paid flagged; payments_disabled → 409 non-retryable.
#305 (O11 2a cancel) MERGED.
Task O11: complete (#300 #305 #306).
#301 (O10 part 1: capturePayment + mismatch dedupe) MERGED. B/C/D local on o10-b-work → scoped re-review.
O10 B–D review ✅ approved, 3M (o10-b-work stale base — cherry-pick only).
#307 (O10 B: late-payment refund) MERGED.
#308 (O10 C: verify) MERGED.
Task O10: complete (#301 #307 #308 #309).
Ruling (O12, after security review): webhook finish fenced by per-claim claimToken; superseded delivery's finish is a no-op.
O12: #310 (dedupe store + fencing) + local 1d51803 (handlers), 3fc9558 (route). Ruling: signed event with malformed ids → 200, row marked rejected, logged by event id (a retry can never succeed).
O12 review: core sound; 1I (malformed signed events still 500 → endpoint-disable risk), 4M. Ruling m3: replay with new header harmless (idempotent handlers). Carry → O13: poll must releaseFailedRefund on failed (only path after early refund.failed webhook).
#310 (O12 A: dedupe store + fencing + rejected) MERGED.
#311 (O12 B: handlers, MalformedEventError) MERGED.
#312 (O12 C1: route, malformed → rejected 200) MERGED.
Task O12: complete (#310 #311 #312 #313). Carry → N: notification side effects dedupe on their own key (event-id header unsigned).
O13: #314 + local 236fdab bb76109 8e318b7 f261d36 440a1ef. Accepted: source 'reconcile', reason payment_not_completed, gateway check before 60-min cancel, getCronSecret separate. Rulings: polledAt to avoid poll starvation; sweep re-checks orders cancelled payment_not_completed in last 24h (catch lost-webhook captures → late refund); set maxDuration; none-provider prepaid stays with staff.
O13 review: 4I (I1 permanent gateway errors starve capture/expire; I2-4 = my rulings). Rulings I1: not_found → treat as no payment (cancel path); other errors rotate via checkedAt, and after 6 consecutive errored checks block for staff (audit). I4: maxDuration + per-step time budget. #314 merging (inert until part 4).
Ruling (O13): only permanent gateway errors (rejected/auth/payments_disabled) count toward the 6-strike check block; unavailable rotates but never blocks.
O13 round 2 ✅ approved. Rulings: sweep covers any cancel from pending_payment (24h); run-level ~50s deadline; step 2 skips orders step 1 checked this run; m4 accepted (client retries on conflict).
#320 (O13 2a) MERGED.
#321 (O13 2b) MERGED.
#322 (O13 3) MERGED.
#323 (O13 4 sweep) MERGED.
#324 (O13 5: 7-day hold cancel) MERGED.
Task O13: complete (#314 #320 #321 #322 #323 #324 #325). Owner actions: Vercel Pro for 10-min cron; CRON_SECRET ≥32 chars per scope.
#302 (O14 B1 stepper) + dependabot #315 merged.
O14: #302 merged. B4a split into B4a-1 OrderSummary + B4a-2 page (accepted). Ruling M2: drop extra announce (focus on step heading suffices); rail as small client component. Deferrals M4→O17, M9→O15.
#326 (O14 B4a-1 OrderSummary) MERGED.
#327 (O14 B4a-2 /checkout page, C1 fixed) MERGED.
Task O14: complete (#298 #302 #303 #304 #326 #327 #328). Carries → O15: send no-op while rxNeeded null; Steps reads rxNeeded from flow; reconcile state when rxNeeded changes on re-read (M9). → O17: verify verifyPayment/payOrder client vs real O10 routes; remove /checkout from PENDING_ROUTES + BUILT_PENDING; M4.
Phase D plan #329 (D1–D24; Opus D2 D4 D6 D8 D9 D16). Merging.
Phase H plan #330 (H1–H17; G1–G14 owner gates). Gap: no Phase P (account pages / P1) plan — H4 gate blocks launch on PENDING_ROUTES incl. /account → write P plan next.
Phase P plan #332 (P1–P12; Opus P3 P4). All phases now planned (O,N,D,H,P).
O15: #331 + local 887da0e 7c38fdc 846120e dd8fb72 6f89b86 c03486f. Rulings: SelectField accepted; 409 address_limit triggers re-read; address POST dedupes identical address server-side (returns existing) so lost-201 retry doesn't duplicate.
O15 review: A/2/3/5/6 ok; 2I (409 re-read missing in 4&7; server address POST not idempotent → own PR before O17), 7M. #331 merging.
#333 (address POST idempotent), #336 (O15 p2), #337 (O15 p3) merged.
#338 (O15 p4 form, I1 form side) MERGED.
Flake: tests/int/order-transition-tx.test.ts 'revocation after the lock waits…' (O2 M6, 300 ms sleep) failed once on #340 CI → follow-up: make it deterministic with a gate. Queue as small test PR.
#341 (O15 p6 tests) MERGED.
Task O15: complete (#331 #333 #336 #337 #338 #340 #341 #342).
O16: split 5 parts. Part 1 = PR #345 (feat/checkout-rx-a, CI green). Review: spec ❌, 2 Important (4 strings missing from copy-approvals.md; 4000ms test timeout masks flake) + 6 Minor -> review-O16-part1.md. NOT merged. Parts 2-5 local on feat/checkout-rx (89fb8725, 5ce12255, 92b08e52, 96670b15).
PAUSED by owner 2026-11-30. RESUME: fix round 1 on #345 (resume O16 implementer), scoped re-review, land; then re-cut parts 2-5 in order; then O17.
RESUMED 2026-12-05. Owner: all agents Opus 5.5, effort medium (supersedes Sonnet/Opus split).
O16: minor (deferred): Try again drops focus to body (rx-upload-panel.tsx:297); load() no unmount guard; LOGIN_EVENT import pulls account-pill into checkout chunk; getter-ref in rx-sign-in needs comment; changeFor unused?; CHANGELOG line long.
O16 fix round 1 dispatched (Opus medium, fresh agent; FIX_BASE c52fe721): I1 copy-approvals rows, I2 4000ms flake; merge main.
Ruling (owner 2026-12-05): PR cap 800 (#347); bigger chunks — adjacent small plan tasks may be combined into one PR when ≤800 and same area; still one review per PR. O16 parts 2-5 (~936) → 2 PRs: (2+3) option card+step body, (4+5) upload tests+page.
O16 fix round 1/5: head 80046a0d (I1 copy rows, I2 listener wait); re-review dispatched.
O16 part 1 re-review: I1, I2 ADDRESSED. minor (deferred): listen.mockRestore not in finally (rx-upload-panel.test.tsx:68-71); O14 shell strings (noRx, stepOf, loading, signInTitle…) missing from copy-approvals.md → final review.
#345 (O16 part 1) MERGED.
O16 part 2: #349 (old 2+3 + 2 deferred minors fixed), 651 lines, CI green (int flaked 2x: order-transition-tx revocation test — schedule fix). Review dispatched.
O16 part 2 review: spec ✅, Approved, 6M. Carry → part 3: m1 focus after form loads (form takes focus or step heading), m2 tests for after-upload/after-cancel (rx-step.tsx:74-85), re-measure budgets, uploaded-item checked+announced test. Owner decision: Upload mode has no "Use this prescription" (Send then Use on Saved) vs prototype — listed for owner. minor (deferred): duplicated element id rx-step.tsx:63; pending focus target never cleared; CHANGELOG part numbering.
#349 (O16 part 2) MERGED.
O16 part 3: #350 (396 lines, CI green 1st try). Budgets / 173,893 product 169,639 /checkout 191,196. Owner/copy: lede joins names with ", " vs prototype "A and B"; O14/O15 visuals (done step shows 1 not check; address summary styling) → final review. Review dispatched.
O16 part 3 review: spec ✅ (task whole), Needs fixes: 1I (Cancel in upload form drops focus to body, rx-step.tsx:82-85), 6M. Ruling: fold in m4 CHANGELOG garbled lines (stale docs). minor (deferred): lede ", " vs "A and B" (owner copy); step-2 Change uses address copy; done step 2 with missing Rx shows Change w/o summary; page upload test no focus check; setLoad inline helper. Carry → O17: validate chosen rxId against current list before placing. Fix round 1 (part 3) dispatched.
O16 part 3 fix round 1/5: 84578694 d55844a8 a391b8eb (head). Squash merge covers the non-typechecking intermediate commit. Re-review dispatched.
O16 part 3 re-review: I1, M4 ADDRESSED; no new breakage.
Task O16: complete (#345 #349 #350; reviews clean after fix rounds). Drop local DB aarvion_o16 (done below). O17 dispatched (resume O16 implementer, Opus medium), worktree [worktree].
Flake fix: #352 (test-only; root cause = reply resolution order ≠ commit order). Review dispatched.
Flake #352 review: Approved, 5M (deferred: unbounded rxChanges.next; unawaited revoke on failure; exact fields match; testing.md wording/(#352); PR body commit count).
#352 MERGED — flaky revocation test fixed.
O17: ~1,800 lines → 4 PRs. Part 1 #354 (554, CI green): order route pending, payOnline handoff, dev fake pay page. Parts 2-4 local on feat/checkout-place-all: P2 73251b6c 437416e8; P3 ae116e56; P4 5cec8df1 3f109574. Owner calls: place button "Place order" (brief) vs prototype "Pay ₹X and place order"/"Place order, pay on delivery"; pharmacist note only on Rx orders. Placed order 404s until O18. Review dispatched.
O17 part 1 review: spec ✅, Approved, 6M. Ruling (load-bearing, money UX): payOnline must return a distinct "unconfirmed" result (verify 503/429/network after Razorpay success: retry verify once after a short wait, then "unconfirmed") — never shown as "payment failed" or "Pay now"; route to the order page, which is the source of truth (webhook/cron apply payment). Do it in part 2; carry → O18 (order page shows "confirming payment" for pending_payment with an attempt). minor (deferred): concurrent payOnline guard (part 3 ReviewStep one-submit must hold — check in part 3 review); confirming state after Razorpay closes; dev pay button error handling; dev page 404 tests; pay-buttons.tsx architecture row.
#354 (O17 part 1) MERGED. Part 2 → fresh implementer (prior context ~390k).
O17 part 2 dispatched (fresh Opus medium, worktree [worktree]): P2 SHAs + unconfirmed ruling.
O17 part 2: #356 (631, CI green). Ruling: after Razorpay success, EVERY non-success verify outcome (incl. 401, online_payments_disabled, payment_not_captured, payment_mismatch) → "unconfirmed" (route to order page); "failed" only for a declined/closed Razorpay payment (no success callback) — money may have been taken in all those cases; reconcile/webhook settle or refund. Implementer applying before review.
O17 part 2 #356: ruling applied (7742297a), 646 lines. Review dispatched.
O17 part 2 review: spec ❌, 1I (stepper.ts:106-111 Rx-no-longer-needed branch returns early, keeps stale method), 6M. Fold in M5 (dismissed doc overclaims 'nothing was paid'). minor (deferred): PaymentStep local choice vs changed options; cod-why id via useId; formatRupees vs Rupees; rxIds doc; confirm shadows window.confirm. Carry → part 3 + O18: dismiss then COD must not create a second order (idempotency key / replay) — check in part 3 review. Fix round 1 dispatched.
O17 part 2 fix round 1/5: 8302f0f8 382bbdbf (+merge). Re-review dispatched.
O17 part 2 re-review: I1, M5 ADDRESSED.
#356 (O17 part 2) MERGED. Parts 3+4 → one PR if ≤800, else two.
O17 part 3: #362 (ReviewStep alone, 566, CI green). Part 4 = 5cec8df1 3f109574 (must drop page's payOnline call; ReviewStep owns it).
Ruling (dismiss→COD in a new tab/cleared storage → second order): accept for now (option c): the unpaid prepaid order auto-cancels after 60 min; rare residual risk = UPI completes late → two live orders, staff cancel one and refund — carry → O21 finish review to decide server option (a) refuse new placement while a pending_payment order for the same cartRev exists. Copy carry: "Confirming payment…" label after Razorpay success → owner copy list. Review dispatched.
O17 part 3 review: spec ✅, Needs fixes: 2I. Rulings: I1 — the in-flight/handed-off state lives in the CheckoutFlow provider (survives step unmount); Change buttons disabled while placing and after hand-off; a late reply never acts on another step. I2 — idempotency key derives from (cartRev, addressId, rxId|none, method) so changed inputs place a new order (old unpaid one auto-cancels at 60 min — ledgered risk); a replay that returns a cancelled order clears the key and places once more with a fresh key; no server change. Fold in m4 (void payOnline needs a catch → route to order page). minor (deferred): Place silent w/o method; all faults "Check your connection"; gateway_unavailable ignores retryAfterSec / COD switch wording; rv cast; tests `as never`; in-memory key fallback untested. Fix round 1 dispatched.
O17 part 3 fix round 1/5: split — #363 (lock + per-choice keys, 230) + local o17-part3-fixes 68317e53 (ReviewStep I1 I2 M4–M7) → into #362 after #363 merges (~757). Carry → O21: server guard against second order in a new tab (accepted risk). Re-review dispatched on 6d684e2c..o17-part3-fixes.
O17 part 3 fix re-review: I1 I2 M4 ADDRESSED; new I (lock restored 'handed' from bfcache after Back → checkout frozen). Fold in: try/finally around the locked section; sync-throw guard on payOnline. Ruling update (owner to know): dismiss→COD can leave TWO live orders if UPI completes late (one paid, one COD) — mitigated by D7/D18 duplicate panel (R15) + O21 server guard decision. Round 2 dispatched; lock fix goes in #363.
O17 part 3 fix round 2/5: be460e37 (#363 bfcache reset + restored counter) + 10ec8e3b local (try/finally lock release, sync payOnline throw). Re-review dispatched.
O17 part 3 round 2 re-review: N-I N-m1 N-m2 ADDRESSED. Ruling (closes both new minors): on pageshow persisted, location.reload() instead of resetting the lock + 'restored' counter — fresh view, no stale place()/Razorpay callback can act; cost: one reload on Back. Then land #363, push o17-part3-fixes to #362.
#363 (O17 part 3a: placement lock, per-choice keys, bfcache reload) MERGED; controller checked e585b68d.
PAUSED by owner 2026-12-06 ('pause work after current task'). In flight at pause: P3 impl, P2 fix (#378), H4 fix (#376), H7 review (#380), D4 fix re-review (#379). Open reviewed+green, merge awaiting owner OK: #362. Not started: O17 part 4 (5cec8df1 3f109574, contract: page doesn't call payOnline, Placed={order}), D4 B1 5dcb1bf2 + B2 6dafaa0f, N10–N12, O18–O21, D5+, P4+, H2 H8–H17.
#362 MERGED (owner OK 2026-12-06). O17 parts 1–3 on main; part 4 pending.
RESUMED 2026-12-12. Owner: Sonnet implementers, Opus reviewers (medium); PRs ~800 lines (combine small same-area tasks).
O17 part 4 + O18: dispatched (Sonnet), [worktree].
O17 part 4: #388 (384, CI green). O18 local feat/order-page (~2080) → split into ≤800 PRs before review. Rulings: "confirming payment" uses a one-order 60-min sessionStorage note (browser-local; another device sees plain unpaid + Pay now) — accepted v1, carry → O21: consider a server-side attempt signal. CI first-load ~220 B above local; home headroom ~16 B in CI → carry → H15 budget recovery, and every store-side PR must re-measure. Owner copy: "Re-order" vs prototype "Order these again"; no invoice button until D23; cancel note only for "Something else". Review of #388 dispatched.
O17 part 4 review: spec ✅, Approved, 7M. Carry → O18a: architecture.md row for checkout-place.test.tsx; handoff.md blocker 6 (checkout built now) and line 115 (gate passes after O18/O19); refused-Rx note should clear when address change clears the prescription; step-heading Change buttons disabled while locked; strengthen the changed-price test. → H15: budgets spec logs measured bytes.
#388 MERGED → Task O17: complete (#354 #356 #363 #362 #388).
O18: split into A groundwork (9f0646b8 9cb4a479 70df336a, 678), B timeline (fb4eb94c, 331), C read-only page (bbde23d7, 740), D actions (e701238e, 440), stacked, local feat/order-page-split. Reviews: A+B, C+D. O17 part 4 minors → carried to the O19 batch instead of O18a.
O18 fix round 1/5: feat/order-page-split-2 — A 771 (a8eee64e 581c9e30 224fe7fd), B 389 (8e3b2e75), C 718 (f522f36c; re-read moved to D), D 706 (3ffeb3d5). Headroom ~6 B/10 B in CI terms (main's own shortfall; home ratchet raise pending in #406). Re-review dispatched.
O18 fix re-review: A-I1 B-I1 B-I2 C-I1 D-I2 D-I3 + O17 carries ADDRESSED; C safe alone (gate refuses while /account pending); merge D right after C. Fold into B: timeline first step must not say '₹X to pay online' for a confirming order or a cancelled order with an unconfirmed payment (money copy). Fold into C: held-order note not role=status (m2). Landing A→B→C→D via the O18 agent.
O18 A #410: CI product first-load 169,912 (12 B over; CI offset ~242 B; +14 B from ROUTES.orders). Ruling (same as D14 C1 home): raise PRODUCT ratchet 250 B to 170,150 as a recorded exception in rulings.md; H15 recovers both.
#410 (O18 A) MERGED (reviewed + product ratchet 170,150 recorded).
#416 (O18 B timeline + money wording) MERGED (fix checked by controller). C next.
PAUSED (usage limit): O18 C agent stopped mid-push (was updating the C CHANGELOG line, typecheck, budgets). RESUME: check the O18 C branch state, finish, open PR, then D.
#419 (O18 C: f522f36c reviewed + confirming into OrderTimeline + held note plain paragraph, tests at order-detail.test) checked by controller, CI 9/9 → landing.
#419 MERGED (O18 C).
OWNER 2026-12-14: PR cap 1000 (ceiling; median ~800; merge only natural pairs; split only past 1000) — #427. Remaining order: docs/superpowers/plans/2026-12-14-remaining-work.md (3 lanes: store, admin, platform; ≤3 implementers).
O18 D: #425 (704, CI 9/9) = 3ffeb3d5 (reviewed) cherry-picked onto main with conflicts in CHANGELOG, architecture.md, order-detail.test.tsx. Scoped re-review of the landing dispatched.
Next (store lane): O19 + N10 as one PR (feat/order-list), after #425. Carries: O17p4 minors (refused-Rx note clears when an address change clears the prescription; step-heading Change buttons disabled while locked; strengthen the changed-price test); footer 'Track an order' → /account/orders; remove /account/orders from PENDING_ROUTES; handoff.md line 115 (gate passes after O18/O19). Briefs: task-O19-brief.md + ../2026-11-28-phase-n-notifications/task-N10-brief.md.
O18 D landing re-review: clean (range-diff identical; B/C fixes intact; tests exact). Carry → O19+N10: restore a test that fetchOrder's first load clears a stale confirming note once the server moved the order on.
#425 MERGED → Task O18: complete (#410 #416 #419 #425).
O19+N10: #429 (625, CI 9/9; RED evidence for N10/O19; stale-note test passes on main — test pins existing clear). Concerns: O17p4 minors already in #410; locked Change unreachable (no test); no-Rx 'placed' line has no notify clause (owner copy); /account stays pending until P9. Task review (Opus) dispatched.
O19+N10 review (#429): O19 ✅ N10 ✅, Approved, 0C 0I 7m. Carry → O21+N12 gate fix wave: reduced-motion hover nudge (orders.css:77, bento.css:48, quick-trust.css:47); 50-order cap with no 'older orders' note; Try again focus + failure announcement (also order page, Rx page); list semantics; returnFocusId test. Owner copy items: 'Placed <date>' on unpaid orders; 'Pharmacist check' on a no-Rx placed order; no notify clause on the no-Rx placed line. Deploy-blocker note: notify clause is only true once real SMS/email providers are live (owner actions 2, 3).
2026-12-15: session restarted; H9 (h8), P5 (p5), D16 (d16) agents resumed from their worktrees; landing #428 → #429 → #431.
#428 MERGED (H14 part A). #429 MERGED → Task O19: complete (#429).
O20+N11 dispatched in the platform lane (e2e-only files; Sonnet, worktree o20, test/e2e-orders). Real app bugs → test.fixme + report, not app fixes.
O20+N11: #443 (501, CI 9/9; 60 local repeats; hydration wait for /dev/pay). Task review dispatched.
O20+N11 review (#443): O20 ✅ N11 ✅, Approved, 0C 1I 11m. Fix round 1: I1 add the /dev/pay/<id> security-header check (carried from H2) on the shared e2e server and update testing.md:250; minors: test.setTimeout above cronUntilDelivered's 30 s poll; link check uses /order/${number}; content checks also assert no patient name/address and cover the SMS body; wrong-Bearer → 401; collectConsoleErrors in the cross-account test; scope ₹774 to the Review step; remove/repair the vacuous 'Nothing was charged' assertion. Carry → O21+N12 gate: pay-buttons.tsx disabled until mounted (then drop the __reactProps hydration wait).
O20+N11 fix round (#443, 652, CI 9/9): /dev/pay header check + shared headers helper, minors, 15 s expect for these specs. Re-review dispatched.
O20+N11 fix re-review: all ADDRESSED. Carry → O21+N12 gate: /dev/pay header request asserts status 200; cross-account console filter narrowed to the order fetch's 404; testing.md notifications row says /order/<number>.
#443 MERGED → Task O20: complete (#443).
O20 + N11 complete (#443). O21+N12 gate: one Opus whole-phase review dispatched (scope = O/N code on main; carries file gate-O21-N12-carries.md). Visual Step 2 → the fix-wave implementer. Step 4 live smokes blocked on owner (Razorpay test keys, DLT, verified domain).
2026-12-16 14:03 PST: weekly API limit stopped all agents 2026-12-15 ~16:00; resumed after reset (D16 fix re-review, O21+N12 gate, P6 review, D9 impl, D18 impl, D16 PR A #447).
O21+N12 gate review (gate-O21-N12-review.md): phases close with fixes; 0C 1I 14m (8 FIX-NOW, 6 PARK); 25 carries triaged (~12 already on main).
Ruling: at most one unpaid order per cart revision — inside the placement transaction, cancel the user's other pending_payment orders with the same cartRev, cancel code `superseded` (+ one NEW order-page string → owner copy list); a late payment on a superseded order goes through the existing automatic refund; the 24 h sweep catches a lost webhook; a capture that commits first bumps rev → the new placement answers cart_changed. Narrows the O plan's "more than one pending_payment order per user is allowed". — why: one cart must never become two live orders (double charge for one basket) — cost if wrong: a customer can't keep two unpaid orders from the same cart revision (no legitimate need).
Ruling (M8): new Date() in the dev-only fake gateway is accepted (never in production; the H4 gate refuses PAYMENTS_PROVIDER=fake) — cost: none.
Fix wave: ONE implementer (Sonnet; owner rule), two PRs along the plan's gate seams (not split further; total ~645 < 1000): PR 1 fix/o-finish-review = I1 + M10 M11 M12 + Step 2 visual fixes + O21 docs (ledger persisted, rulings, handoff); PR 2 fix/n-finish-review = M1 M2 M3 M4 + N12 docs + the M8 ruling line. Parked M5 M6 M7 M9 M13 M14 per the review. Step 4 live smokes blocked on owner (Razorpay test keys, DLT, verified domain). OWNER: delete stray remote branches feat/order-rules-b, -b2, feat/payment-gateway-contract, -a, -b (needs owner OK).
