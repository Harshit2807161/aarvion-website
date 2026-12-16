<!-- Persisted from the Phase N execution ledger on 2026-12-16 by the N12 finish-review fix wave. Verbatim except for redactions for the public repo: worktree names became [worktree] and no agent ids, absolute paths or personal data are kept. The rulings in it that bind later work are also in docs/decisions/rulings.md. -->

# SDD ledger — plan: docs/superpowers/plans/2026-11-28-phase-n-notifications.md
Model split: Sonnet N1 N2 N3 N4 N7 N10 N11; Opus N5 N6 N8 N9 N12.
Carries in: O12 m3 (side effects dedupe on own key); O13 (N6/N8 reuse assertCronAuth, add crons to vercel.json); refund.processed hook.
N1: #335 (rules) + local 73ceb0a (masks). #334 closed (over cap). Ruling: NotifyVars.link must be https with APP_URL origin (no javascript:/foreign links). Accepted: extra guards, mask.ts own row.
Ruling (N1): http link allowed only in the unset-APP_URL dev fallback (localhost); configured http APP_URL refused.
N1 review: A approved; 2I (COD placement dedupe seq; retryAt/MAX_ATTEMPTS off-by-one) → fix in part B before N5/N6/N9. #335 merging.
Ruling (N1 I2): keep the planned waits 1/5/15/60/240 min → TOTAL_SENDS = 6 (1st + 5 retries), MAX_ATTEMPTS = 5 retries; N6 counts that way. Carries → N2: M2 bare https APP_URL origin; M5 trackingUrl userinfo/length; rx_rejected wording must not assume an Rx.
Task N1: complete (#335 #339).
N2: #343 (A: rules M2/M5, DLT SMS) + local d56f9248 (B: runbook, email). Rulings: rx_rejected generic copy accepted (update stale N2 ruling in B); order_placed must be generic (no prescription claim) — fix; SMS part counts pinned instead of 160-char rule; new email status lines → owner approval.
N2 review: approved; I1 → only order_placed generic (rx_approved gated by N1 M1 to rxRequired orders, pin with test); M1–M3 fixes.
#343 (N2 A) MERGED. B + part 3 (runbook) to finish before pause.
#344 (N2 B) MERGED. Part 3 pending, then pause.
#346 (N2 part 3 runbook) MERGED. N2 complete. PAUSED by owner; N3 next.
RESUMED 2026-12-05. Owner: all agents Opus 5.5, effort medium (supersedes model split line above).
N3: dispatched (Opus medium), worktree [worktree], BASE origin/main 0f5d14a9.
Ruling (owner 2026-12-05): PR cap 800 (#347); bigger chunks — adjacent small plan tasks may be combined into one PR when ≤800 and same area; still one review per PR.
N3: #348 (544 lines, CI green). Ruling: network error/timeout stays retryable (a duplicate order SMS costs less than a lost one) — carry → N6: treat retryable-with-no-status as outcome_unknown, consider idempotency/dedupe before resend — cost if wrong: occasional duplicate SMS. Review dispatched.
N3 review: spec ❌, 1I (docs/dev setup.md:66 + deploy.md:44 stale, MSG91_* env rows missing), 6M. Ruling (m1, load-bearing for N6): adapter distinguishes connection failure (safe to resend) from timeout (outcome unknown) via ProviderError reason `network` | `timeout`; carry → N6: timeout and 502/504 = outcome_unknown, connection failure = plain retry. Ruling: plan line 87 wins — fetch injected (fakeFetch), not MSW; drop "over MSW" from N dispatches. Other minors deferred (see task-N3-review.md). Fix round 1 dispatched.
N3 fix round 1: 3bbfab1b 42986a85 (I1 docs, M1 timeout/network reason). Re-review dispatched.
N3 re-review: I1, M1 ADDRESSED. Ruling (m): ECONNRESET under network may follow an accepted SMS → N6 treats network as 'very likely not sent' (retry OK, rare duplicate accepted); fix comment wording in N6. 
Task N3: complete (#348, review clean after round 1).
N4: brief extracted; queued until the flaky-test fix frees an implementer slot (cap 2). Resume N3 implementer for N4 (knows contract v2).
N4: dispatched (resume N3 implementer, Opus medium) in [worktree].
N4: #351 (613 lines, CI green). Shared fetchFailure in provider-error.ts. Concern: OTP send doesn't call assertSendable (relies on getDeps refusal). Review dispatched.
N4 review: spec ✅, Approved, 4M. Carries → N6: call assertSendable before marking a message sent; Resend 409 → reason idempotency_conflict, record as likely sent (not dead) + fix resend-email.ts comment; cancel non-2xx response bodies in both adapters (res.body?.cancel()); network = very likely not sent, timeout/502/504 = outcome_unknown. minor (deferred): providers↔notifications import cycle (isTestSender); optional assertSendable in login OTP send (Ruling: not a prod gap — getDeps refuses at build).
Task N4: complete (#351, review clean). N5 queued for next free implementer slot.
N5: dispatched (resume N3/N4 implementer, Opus medium), worktree [worktree].
N5: #353 (696 lines, CI green). Rulings: settle's lease fence must be REQUIRED (stale sender must never settle a newer claim; same as O12 claimToken) — cost: one more arg for N6. Resend 409 / timeout / 502/504 → dead with lastError outcome_unknown (never resent; no separate "likely sent" state) — cost if wrong: ops can't tell likely-sent from unknown. seq accepts "placed" (N1 ruling). Review dispatched.
N7: dispatched (fresh Opus medium), worktree [worktree].
N5 review: spec ❌, 1I (lease fence optional — my ruling says required), 7M. Ruling (M1, load-bearing, customer-facing): cap email re-queue in the store — recoverExpiredLeases marks an email dead (lastError outcome_unknown) once attempts ≥ TOTAL_SENDS, so no resend after Resend's ~24h idempotency window — cost: a rare stuck email is dropped, not resent. Ruling: PR cap 800 supersedes plan's 400 (#347); review-common.md fixed (pointed at KR plan). Fix round 1 dispatched.
N5 fix round 1/5: a66d9ab7 (+ merge 3ed78110), 743 lines. Re-review dispatched.
N5 re-review: I1, M1 ADDRESSED. minor: CHANGELOG 'past that cap' wording.
Task N5: complete (#353, clean after round 1). N6 queued (needs N3 N4 N5 — all merged); next free slot.
N7: #355 (CI green). Carry → N8: loop list() until cursor null (memory/local may return one empty final page). Review dispatched.
N6: dispatched (resume N3-N5 implementer, Opus medium), worktree [worktree].
N7 review: spec ✅ (⚠️ real Blob list unverified → N12 smoke), Approved; I1 = CHANGELOG conflict only (land.sh unions). Carry → N8: local stat may throw if a file is deleted mid-list (tolerate ENOENT); Blob hasMore without cursor ends silently; don't log cursors (they are keys). minor (deferred): pageOfSortedKeys module header; local upper-limit test.
Task N7: complete (#355). N8 queued.
N6: 840 lines → A #357 (adapters, 63) + B 443113e0 (sender + cron, 778). Rulings: retries per N1 (dead after 6th failed send; brief's 'five failures' superseded by N1 ruling); non-ProviderError from provider → outcome_unknown dead; pre-send error → defer 1 min (accepted). Whole-task review dispatched on feat/notify-sender.
N8: dispatched (fresh Opus medium), worktree [worktree].
N6 review: spec ✅, Approved; I1 = B CHANGELOG dup/PR number (carry). minor (deferred → N12 finish review): render errors as outcome_unknown; no lease check pre-send; claimNext/settle throw aborts run; skip/defer logged at error; deferred:error no lastError; test gaps (lease_lost, pre-send defer, 408/429/500, Resend test sender, order-dependent privacy assert); mock-sms import cycle. Watch e2e on B.
N6 B: #358 (cherry-pick of reviewed 443113e0, CHANGELOG I1 fixed). N8: #359 (694, CI green); fail-closed staging deletes. Review dispatched.
Task N6: complete (#357 #358; whole-task review approved; B verified = reviewed commit except CHANGELOG/architecture rows).
N9: dispatched (fresh Opus medium), worktree [worktree].
N8 review: spec ✅ (⚠️ real Blob list/del → N12 smoke), Needs fixes: 1I (deletes unaudited when a later step fails; Promise.all del), 4M. No live-file deletion path found. Ruling (m1, load-bearing for retention): a persistent list/cursor error must not block the sweep forever — reset the stored cursor after a failed page (start over next run). minor (deferred): malformed keys invisible on no-delete runs; staging-first budget may starve rx/; architecture row placement. Fix round 1 dispatched.
N9: #361 (509, CI green). Rulings: outbox write failure blocking the order change is intended (atomic: notify iff committed) — cost: an outbox outage blocks transitions (retryable). Carry → Phase D: ship form validates courier/AWB against NotifyVars shape (else shipped SMS dies at send). Late capture on cancelled pending_payment → only 'refunded' (plan ruling). Review dispatched.
N8 fix round 1/5: b23777b0 (I1 + M1). Split: #360 (list hardening = reviewed 7fc0f584) MERGED; #359 rest. Re-review dispatched.
N8 re-review: I1, M1 ADDRESSED; no new unsafe-delete path. minor (deferred → N12): persistent non-cursor rx-staging/ error still stops rx/ sweep; transient error on resumed cursor drops progress; non-object throws get no partial counts.
N9 review: spec ✅, Needs fixes: 1I (configured http APP_URL e.g. playwright http://localhost:3100 → ZodError aborts every notifying transition). Ruling (amends N1 link ruling): http APP_URL is accepted only when its host is localhost/127.0.0.1/[::1] AND not production (isMockForbidden() false); production requires https, refused at env validation/startup, not at enqueue — cost if wrong: dev links are http. minor (deferred): pre-update doc named 'updated' in recordRefundRequested (fold in, cheap); no e2e of reconcile paths; refunds.ts architecture row; broad 'names no product' test. Carry → Phase D + rulings.md: courier/AWB validation. Fix round 1 dispatched.
Task N8: complete (#360 #359; clean after round 1).
N9 fix round 1/5: c4cc0540 a5d5a42b (+merge), 651 lines. getDeps now refuses non-https APP_URL where isMockForbidden. Re-review dispatched.
N9 re-review: I1, M1 ADDRESSED; startup https check safe for dev/e2e/build/Preview(per deploy.md).
Task N9: complete (#361, clean after round 1). N10 waits on O18; N11 on N10+O; N12 finish review last.
PAUSED by owner 2026-12-06 ('pause work after current task'). In flight at pause: P3 impl, P2 fix (#378), H4 fix (#376), H7 review (#380), D4 fix re-review (#379). Open reviewed+green, merge awaiting owner OK: #362. Not started: O17 part 4 (5cec8df1 3f109574, contract: page doesn't call payOnline, Placed={order}), D4 B1 5dcb1bf2 + B2 6dafaa0f, N10–N12, O18–O21, D5+, P4+, H2 H8–H17.
RESUMED 2026-12-12. Owner: Sonnet implementers, Opus reviewers (medium); PRs ~800 lines (combine small same-area tasks).
OWNER 2026-12-14: PR cap 1000 (ceiling; median ~800; merge only natural pairs; split only past 1000) — #427. Remaining order: docs/superpowers/plans/2026-12-14-remaining-work.md (3 lanes: store, admin, platform; ≤3 implementers).
N10: reviewed with O19 in #429 (approved).
2026-12-15: session restarted; H9 (h8), P5 (p5), D16 (d16) agents resumed from their worktrees; landing #428 → #429 → #431.
#429 MERGED → Task N10: complete (#429).
#443 MERGED → Task N11: complete (#443).
2026-12-16 14:03 PST: weekly API limit stopped all agents 2026-12-15 ~16:00; resumed after reset (D16 fix re-review, O21+N12 gate, P6 review, D9 impl, D18 impl, D16 PR A #447).
N12 gate (2026-12-16): the whole-phase review found 0 Critical, 0 Important and four FIX-NOW Minors (M1 a stuck rx-staging/ error stops the rx/ sweep; M2 a render error recorded as outcome_unknown; M3 the email link allowed http only for localhost; M4 skipped and deferred logged at error); M5 (a claimNext or settle throw aborts the run), M6 (deferred:error has no lastError), M13 (test gaps) and M14 (MSG91 variable names, a Step 4 smoke) stay parked.
Fix wave: fix/n-finish-review applies M1 to M4 test-first, one commit each, with these docs. Step 4 live smokes (one real email with a verified domain, one real SMS per template with DLT) are blocked on owner actions 2 and 3.
