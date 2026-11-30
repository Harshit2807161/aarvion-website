<!-- Persisted from the Phase K+R execution ledger (.superpowers/sdd/2026-11-27-phase-kr-cart-prescriptions/progress.md) on 2026-11-29. Verbatim except for redactions for the public repo: local paths became repo-relative, local worktree names became [worktree], and agent ids became [agent]. Rulings are copied into rulings.md ("Phase K+R execution rulings"); this file keeps the order and the context. The KR8 finish review and its fixes are recorded at the end. -->

# SDD ledger — plan: docs/superpowers/plans/2026-11-27-phase-kr-cart-prescriptions.md
Started 2026-11-27. Spec: docs/requirements.md (cart, prescriptions, checkout). Carries/rulings from the UI-phase ledger (.superpowers/sdd/2026-11-17-phase-ui/progress.md) bind; the plan's Global Constraints copy the relevant ones.
Ruling: keep K7 cart drawer (spec §5.5). Ruling: R5 fallback — chunked upload through our route if private Blob client uploads are unsupported.
Dispatched wave 1: K1 cart rules ([agent], [worktree]); R1 Rx model ([agent], [worktree]); R2 Rx file checks ([agent], [worktree]). R3 storage providers waits for a free worktree.
KR plan committed: #174 merge: MERGED (plan + rulings.md + handoff).
R1: split → A PR #181 (IST dates, review inputs; 249; green), B f698855 (reviewRx), C 70130a6 (rxView). Review A–C (full b6b5dcbaf2a1cbb4434a4488900008e0d774c0da) dispatching (sonnet).
R2: split → A PR #180 (image checks + re-encode; 291; green), B c7897c3 (PDF scan). #177 closed. Review A+B dispatching (opus, security).
R1: review (sonnet) spec ❌ 0C/3I/5M — I1 revoke can null dates (optional params); I2 unknown status fails open; I3 CHANGELOG under [0.1.0]. Fix round dispatched (discriminated input). Rule added to dispatch-common: CHANGELOG under [Unreleased].
K1: split → A PR #179 (rules + delegation; 356; green), B 9503001 (cartTotals). Review A+B dispatching (sonnet).
  Ruling: an order of exactly 20 packs is allowed (limit = 20 per order, inclusive); the brief's example that refuses 10+10 is a plan defect.
K1: review (sonnet) spec ✅ approved 0C/1I/7M — I1 no addLine exact-20 test. Fix dispatched. Owner note: guest merge past 20 can drop the server's later lines (per brief).
R1A: fix round cfdc91b (CHANGELOG under Unreleased; \u escapes; joiner tests; 268; green). #181 merge: MERGED. B 3b38590 / C 3256767 to open in turn.
R2: review (opus) spec ❌ 0C/4I/8M — I1 PDF name delimiter bypass (/JS%, /JavaScript\0, /Encrypt%, page hiding); I2 object streams: legit ObjStm PDFs refused, decoy-page bypass; I3 test gaps; I4 CHANGELOG PR numbers.
  Ruling: inflate /Type /ObjStm FlateDecode streams now (zlib inflateSync, maxOutputLength, shared 32 MiB budget), refuse other filters/inflate errors, rescan; pages = max(leaf count, largest /Count). Refuse /GoToR and /GoToE (NTLM leak); allow /URI. Add sharp .timeout(). Delimiter = negative lookahead on PDF regular chars (NUL counts as whitespace).
K1A: fix f61853a (exact-20 addLine test, mergeLines cleaning tests); 371; green. #179 merge: MERGED.
R4 prep: #185 PersonName exported from login.ts, reused in review.ts (29 lines). Merge: MERGED. Note: review.ts now imports login.ts at runtime — server-only; if client code ever needs rx constants, split them into a zod-free module.
R2A: #180 (image checks + sharp 5 s timeout + exact-8 MiB test; 300; green) merge: MERGED. Flaky under parallel unit: heavy image tests got 20 s timeouts; subset-fonts/audit tests flaked once (phase-end: investigate unit flakiness under load).
R3: split → A PR #182 (local store, refuse memory/local on Vercel; 293; green), B 05cac11+eb83866 (@vercel/blob private store). R2A #180 MERGED. Review R3 A+B dispatching (opus).
K1B: #186 cartTotals + property test (108). Controller merged main (eb1eac4). Merge: MERGED. K1 COMPLETE if merged.
R3: review (opus) spec ✅ 0C/2I/7M — I1 getDeps all-or-nothing: a missing FILE_STORE/Blob token 500s every route incl. OTP login; I2 overwrite semantics differ (Blob refuses, memory/local overwrite).
  Ruling: lazy FileStore wrapper (EnvError on first file use; dynamic Blob import) + Vercel build-time gate for FILE_STORE/token; all stores refuse existing keys with FileExistsError; R4/R5 treat 'already exists' as idempotent via content hash. Note R5: client token can't constrain access — rely on private store; R7 smoke tests a public-upload refusal.
R1B: #184 (reviewRx discriminated input, fail-closed; in-process TZ matrix — Node re-reads TZ on assignment; 343; green). Merge: OPEN.
R1B: controller merged main into #184 (4c71e99). Merge: MERGED.
R3A: controller merged main into #182 (e983015). Merge: OPEN. A2 (feat/rx-storage-providers-a2: lazy store + FileExistsError) opens next as its own PR; scoped re-review.
R2B: split → B1 PR #188 (fail-closed name terminator, page counting, test rows, GoToR/GoToE; 303; green), B2 869ea51 (ObjStm inflate under 32 MiB). Re-review B1+B2 dispatching (opus).
R3A: second controller merge (4113e80). Merge: MERGED.
R3A #182 MERGED. R1C #189 (rxView; 201) merge: MERGED UNKNOWN.
PAUSE (usage limit): merged K1 (#179, #186), R1 (#181, #184, #189), R2A (#180), R3A (#182), #185. In flight: K2 ([agent], [worktree]); R2 B1 #188 + B2 869ea51 under opus re-review; R3 A2 opening ([agent], [worktree]), then R3 B; R4 agent ([agent], [worktree]) waits for R2B/R3. Then K3–K7, R5–R7, KR8.
R2 re-review (opus): NOT addressed — 2 Critical: (1) ObjStm detection bypassable 5 ways (fails open, poppler confirms JS); (2) scan CPU DoS: 396 s on a 60 KB file (already on #188). Important: #188 reverts #186's docs (stale base).
  RULING (approach change): stop regex-scanning PDFs. Use a real parser — pdf-lib (load with size cap + timeout via worker/AbortSignal), enumerate every indirect object incl. object-stream members, refuse if any dictionary carries /JS /JavaScript /OpenAction /AA /Launch /GoToR /GoToE /SubmitForm /ImportData /RichMedia /EmbeddedFile(s) /XFA /Thread /Sound /Movie /Rendition, refuse encrypted, pages = getPageCount() ≤ 20, refuse on ANY parse error (fail closed). Keep a cheap byte prefilter only for 'obvious refuse'. #188 is NOT merged as is. Cost: pdf-lib dependency (~MIT, server-only).
K2: split A #187 (session refresh headers; 133), B 60db022+0dd045c (carts store), C 6954d32 (service). Rulings: MAX_ATTEMPTS 25 with jittered backoff accepted (plan's 3 made concurrent-add tests impossible; Review Focus 1 text updated at phase end); rev = ok-count accepted; getPurchasableBySlugs >20 RangeError → K3 caps first.
R3 A2: #191 MERGED (lazy file store — login survives bad FILE_STORE, int-tested; FileExistsError; type allowlist; bounded reads). R3 B next (Blob mapping, dynamic import, token EnvError, build gate).
K2: review (opus, A–C) spec ✅ approved 0C/0I/8M. #187 (A) merge: OPEN.
  Ruling: mutateCart gets a 2 s total deadline (performance.now) + capped exponential jitter random()*min(50, 2**attempt) ms, same 409 on deadline. Ruling (M1): every mutation drops retired/unpurchasable lines before the cap check, so a hidden product never blocks an add.
K2A: controller merged main into #187 (8256924). Merge: MERGED.
R3B: #194 (lazy Blob store, BlobError→FileExistsError, vercel-build gate; 370; green) merge: MERGED. R3 COMPLETE if merged (#182, #191, #194). Owner/deploy note: confirm Vercel build command runs 'pnpm vercel-build'; R7 smoke double-puts against the real store.
  Ruling: R4 starts now — it consumes checkRxFile from main (PDFs refused as unsupported_type until the R2 parser PR lands; then they flow through unchanged).
K2B: #195 (carts store + deadline/backoff + deterministic 409 tests; 361; green) merge: MERGED. C split → C1 810120b (service CRUD + M1/M4/M6), C2 a70385d (merge + quote, M5).
R2: #188 closed; replacement #193 (pdf-lib in a worker, 3 s timeout, fail closed; 372; green). Re-review dispatching (same opus reviewer, attack files).
K2C1: #197 (cart service CRUD, prune-before-cap, getCart fallback; 391; green) merge: MERGED.
R4: split → A PR #198 (records, staging, indexes, audit actions; 302; green), B 162de88 (upload service). Review A+B dispatching (opus).
R4: review (opus) A ✅ / B ❌ 0C/3I/8M — I1 staged delete fatal after insert; I2 audit silently dropped; I3 B CHANGELOG. #198 (A) merge: OPEN.
  Ruling (I2): record + audit in ONE Mongo transaction (takeStaging, insertRx, appendAudit with a session) after peek/check/put — exist together or not at all; aborted txn returns the slot for retry. rx.view audit fails closed. Ruling (I1): staged-file delete is best-effort after the transaction (N's sweep cleans up).
R2 #193 re-review (opus): 1 NEW Critical — pdf-lib parses differently from viewers (ignores xref, last-duplicate wins, indirect /Type ObjStm skipped, dual trailers): 7 files pass while poppler sees JS. Important: memory ~1 GB under zlib bombs (bounded only by timeout); deployability (worker loads pdf-lib at runtime → not traced on Vercel).
  RULING (defense in depth, not re-save): keep original bytes (signatures stay valid). In #193: refuse any reference to an object pdf-lib never parsed; walk every copy of duplicated objects (PDFParser hook on context.assign); concurrency limit 1 scan/process (queue, refuse when queue > 4); timeout 1 s; allow /OpenAction destination arrays (direct or via ref), refuse action dicts incl. /S /URI and /S /GoTo; rebuild fixtures with JS inside ObjStm annotations. Residual (dual-trailer /Root) accepted + documented.
  CARRY → Phase D (admin Rx viewer) HARD REQUIREMENT: PDFs are rendered to the pharmacist only via pdf.js with enableScripting:false inside a sandboxed iframe (CSP sandbox, no allow-scripts for the doc), never opened in a native viewer; download = original bytes only behind an explicit 'download' with a warning. CARRY → R5: serverExternalPackages ['pdf-lib'] + outputFileTracingIncludes for pdf-lib/@pdf-lib/*/pako/tslib on the upload route; maxDuration + memory set; Vercel preview smoke uploads a 1-page PDF expecting ok.
R4A: controller merged main into #198 (3e663d9). Merge: MERGED.
R4A #198 MERGED. K2C2 #199 MERGED (merge + quote). K2 COMPLETE (#187, #195, #197, #199). K3 next ([agent]).
R2: #193 (parser base, hardening reverted out for size) merge: MERGED — no route calls checkRxFile yet, so the gap is not live; hardening A (9ca3791) + viewer fixtures (e7d31e6) follow immediately.
  Ruling refinement: user-clicked link annotations (/Annots /Link with /A /S /URI or /S /GoTo) are ALLOWED (Word/Docs hyperlinks); only automatic triggers are refused — /OpenAction action dicts, /AA, and the banned keys. Viewer renders with scripting off.
R2 hardening 1: #208 (duplicate-object walk, dangling-ref refusal, 1 scan/process + queue 4, 1 s timeout, OpenAction destinations only, click-only link actions allowed except banned types; 264; green) merge: MERGED. Viewer fixtures PR next.
R4B: fix round → full 2a3ea52 split B1 #206 (startRxUpload; 113; green), B2 finish + txn, B3 fault tests. Scoped re-review over 2a3ea52 dispatching (opus).
K3: split → part 1 PR #205 (4 cart routes, http.ts, M8; 333; green), part 2 feat/cart-api-b (merge + quote). Review both dispatching (opus).
PR #204 merge: MERGED
PR #209 merge: MERGED
R2 COMPLETE (#180, #193, #208, #209). Docs #203, #204 merged.
R4B re-review (opus): addressed; NEW I: N-I1 unknown-commit path deletes the final file though the record may exist; N-I2 PDF 'busy' treated as rejection (should keep staged file, retryable); N-I3 #206 stale duplicate CHANGELOG line. Note: #208 dropped #197/#198 CHANGELOG entries from main — #206 restores them. Carry → Phase N: sweep rx/ files with no record (N-M2).
K3: review (opus) spec ✅ 0C/1I/7M — I1 no-PII log test can't fail. Fix dispatched; merge lists dropped guest lines in removed (for K4).
Merges: #196 (search Enter fix with N1) MERGED; #205 (K3 part 1) MERGED. New tool .tools/land.sh: auto merge-main (CHANGELOG-only union) + merge-gate per PR, sequential. Landing 206, 201, 200, 207, 202.
Ruling (K4): sign-in merge listens to new SIGNED_IN_EVENT (fired by AccountPill onSignedIn), not LOGIN_EVENT — LOGIN_EVENT opens the dialog, merging on it would run before sign-in — cost if wrong: one extra event name to rename.
Ruling (K4): toGuest(keepLines=false) default empties on 401; page load with no session passes true — 401 means the server cart is gone, a fresh load should keep the guest's lines — cost if wrong: a guest cart cleared/kept unexpectedly, one-line flip.
Ruling (K4): existing cart tests moved to seedGuest (old v0 key not migrated) and quote-debounce test placed in PR 3 to keep PRs ≤400 — pre-launch, no real v0 carts exist — cost if wrong: none for users.
Parked (H): CI int job hung 53 min on #206 (pnpm test:int, no timeout-minutes); rerun passed. Add timeout-minutes to CI jobs in H1 — cost if skipped: hung runs block merges for up to 6h.
R4 B2 #211 review round 0: spec ❌ (refusal tests dropped), 3 Important (I1 delete on failed read, I2 peek-not-claim, I3 tests). Fix round 1 → [agent]. Ruling: unsupported_type/file_missing tests go to B3, which merges right after B2 and before R5 — keeps B2 ≤400 — cost if wrong: refusal paths untested for one PR.
Landed: #206 (R4 B1), #201, #200, #207, #202 (UI fix wave), #210 (K3 part 2 — K3 COMPLETE). CI int hang on #206 rerun passed. K4 PR1 cutting ([agent]); UI docs follow-up ([agent]); R4 B2 #211 fix round 1 ([agent]).
R4 B2 fix round 1: head c4f6164 (399 lines). I1 fail-closed; I2 lease moved to feat/rx-finish-lease PR (split, 571 lines total); refusal+race tests in B3. Scoped re-review.
Ruling (R4): #211 merges with I2 lease deferred; the lease PR (feat/rx-finish-lease) and B3 must merge before any R5 route calls finishRxUpload — no route reaches it yet, so the duplicate-work cost is unreachable — cost if wrong: duplicate sharp/Blob work per concurrent finish until the lease lands.
UI phase CLOSED: docs follow-up #212 merged; UI ledger persisted (docs/decisions/phase-ui-ledger.md, rulings.md); UI workspace moved to Trash.
K4 review round 0 (chain e7c43c5..1927179): spec ❌, 1C 8I 7M, all in parts 2–4; part 1 (#213) clean → merging. Fix round 1 → [agent]. Ruling (K4 C1): LoginFlow dispatches SIGNED_IN_EVENT before router.replace (soft nav keeps CartSync mounted) — cost if wrong: one more event caller. Ruling (K4 I5): on quote failure keep last good view, mark it stale, retry with backoff; debounce raised to 400 ms — plan's 150 ms vs 60/min limit conflict resolved toward the limit — cost if wrong: slightly slower guest totals.
R4 B2 #211 MERGED. Lease PR next ([agent]). K4 fix round 1 done (parts 2–6: af5ce39 c0127c2 8ac5225 a482295 b050b9f); scoped re-review.
K4 re-review round 1: 0C 3I 3M (parts 3–4). Part 2 clean → open. Fix round 2. Ruling (K4 R1-I2): '+' stays relative (server op or latest server-confirmed qty) and add visibility refetch now (closes M2) — cross-tab overwrite is data loss — cost if wrong: one extra GET per tab focus. Carry (owner): spoken copy for a 401 sign-out in cart (M4).
R4 lease #214 open (b988faf, 203 lines). Note: int failed at ~36s on #211 and #214 then passed on rerun — new flake to diagnose if it recurs.
Phase O plan #216 (21 tasks O1–O21; O0 = merged #35–#39). Ruling: returns flow (damaged/wrong/expired within 48 h) goes to Phase D (staff marks return, triggers executeRefund) — no phase owned it — cost if wrong: one admin task moves. Ruling: invoice/GST blocked on owner action 8, planned in D after owner supplies GSTIN/HSN. Owner actions added: Razorpay auto-capture, webhook + secret, Vercel Pro cron.
R4 lease #214 review: spec ✅, approved, 4 Minor (carried to B3: fenced release). Int flake cause open (concurrent-lease test is the only order-dependent assert).
K4 part 2 = #215 (landing). Fix round 2 done: parts 3–6 cfd3046 de9bcc2 219462c cbfc4b9 (232/395/176/393). CI int hang/flake → debugging agent, worktree [worktree] branch ci/int-hang.
#214 (R4 lease) MERGED. #215 (K4 part 2) MERGED. R4 B3 next ([agent]).
K4 re-review round 2: spec ✅, 0C 2I 2M (parts 5–6, wake refresh). Parts 3–4 clean → open in order. Fix round 3 → part 5.
K4 part 3 = #218 (landing). Fix round 3: parts 5–7 3757b3b 61d72ab b78af30; scoped re-review.
#218 (K4 part 3) MERGED. #217 (R4 B3a tests) MERGED. B3b next (has fenced release prod change → review).
K4 re-review round 3: spec ✅, approved, 1 Minor. Ruling (K4 R3-M1): parked — narrow double-add after a lost '+' plus fast retap; caps still bound it server-side (10/product) and the cart page shows the true qty — cost if wrong: one extra pack in a rare case, visible before checkout. K4 review CLEAN; parts 4–7 open in order.
R4 B3b #220 review: ✅ approved, 2 Minor. Carry to R5: busy→503+Retry-After; fresh now per request (lease app clock, L-M2 parked: DB clock skew across instances is bounded by NTP, cost: lease ±skew); Blob client token pinned to slot key; rx.view fails closed; consumeStaging fence test (F-M1).
Task R4: complete (#198 #206 #211 #214 #217 #220, 2 Minors carried to R5)
Ruling (K4 budget): #219 product page 170,106 > 170 kB ratchet. Ratchet unchanged (ratchets only go down); signed-in cart mode (user store + queue) moves behind dynamic import loaded on session 'in'/SIGNED_IN_EVENT, guest taps queue and replay — guests never need it, no focused-input swap — cost if wrong: first signed-in cart action waits one chunk. Parts need ≥600 B headroom (CI reads ~250 B higher).
R5 dispatched (fresh opus agent, [worktree], feat/rx-api) with R4 carries + deploy items.
#221 (CI int hang root-cause fix: spawnSync blocked mongod log pipe; timeout-minutes on all jobs) MERGED. Parked H item resolved.
#222 (K4 prereq: lazy guest quote; budget headroom) MERGED. Minor parked: a failed chunk load retries only on next cart change (view stays stale) — cost: stale totals until next tap while offline.
Ruling (K4 test deferral): #219 merges with queue/epoch/relative-add/revert/401 tests deferred to the next PR (a97528b + 2 signIn tests); conditions: (1) that tests PR + part 5 restore every moved case and rebuild quiet refresh, network-failure refresh, single queued refresh, refused tap inside user-mode.ts (abandon() clears queued-refresh flag) before part 6 opens; (2) part 6 (mounts CartSync) merges only after part 5; (3) R4-M1 retry signIn after chunk-load failure lands in part 6 with a test — no route mounts user mode until part 6, so nothing user-visible depends on the untested code — cost if wrong: a regression hides one PR longer.
#223 (K4 deferred tests + online retry) — headroom 599 B accepted (1 B under 600 target; CI passed) — cost: none, ratchet unchanged. Parts 5–6 must keep CartSync/user-only code lazy to stay ≥600 B.
Ruling (K4 part 6 budget): CartSync renders nothing, so it mounts lazily (dynamic import on idle/first interaction, no SSR) instead of in the main chunk — product headroom is 588 B — cost if wrong: merge/refresh listeners attach ~1 idle tick later on first load; SIGNED_IN_EVENT before mount is covered by the mount-time session check.
#225 (K4 part 5) MERGED after P5 fixes. Part 6 (lazy CartSync) next.
R5: 5 PRs (A #224 open; B–E local 7535d37 a386696 69cf376 a26286f). Incident: shared git stash popped another agent's stash in [worktree], restored, not committed. Whole-stack review dispatched.
Ruling (K4 part 6 budget): accept 461 B product headroom (≥ CI's ~250 B offset; ratchet unchanged). K5–K7 must not grow product/home first-load: cart drawer and /cart-only code lazy. H phase adds a budget-recovery task (framework chunk audit) — cost if wrong: next shared-chrome change trips the ratchet and needs its own trim.
K4 part 6 review: ✅ spec; 2I (P6-I1 6b breaks CartReconcile standalone; P6-I2 6c loader import failure never retried), 2M. 6a #226 merging.
R5 review: spec ❌, 0C 4I 10M; security core verified (ownership-in-query 404s, audit-before-bytes, pinned token, sharp/pdf-lib traced). Fix round 1 → [agent]. Carry to R6: sandbox CSP may block Chrome inline PDF (M1); R5 B–E must all land before first deploy (M10).
Ruling: accept 442 B product headroom for K4 6c (retry arming is correctness; still > CI offset ~250 B) — cost: next shared-chrome change needs a trim first. Floor: 300 B; below that, trim before merge.
K4 6c #228 review: ✅ approved, 2M. Merging; 6d follows immediately (no deploy exists yet). 6d carries focus fix, 2 retry tests, 6c-M1 e2e (block CartSync chunk first load then unblock) and 6c-M2 if small.
#229 (K4 6d) MERGED.
Task K4: complete (#213 #215 #218 #219 #222 #223 #225 #226 #227 #228 #229 #230; parked R3-M1, M4 copy). K5 → fresh agent.
R5 re-review round 1: ✅ approved, 3 new Minor (E: trace check covers 3 routes + hashed sharp link; import.meta.main guard; C/D changelog wording). Skips M5/M7 accepted. A #224 merging; B–E in order.
#231 (R5 B) MERGED. R6 carry M1 recorded in task-R5-report.md 'Carry → R6'.
#233 (R5 C) MERGED.
K5 review: ✅ spec, 1I (K5-I1 line '+' uses set → cross-tab overwrite), 3M. Carries to K6: start pricing on mount (acceptance test); pending-slug row with Remove; focus after Remove (K6+K7 each, tested). Part 1 #232 merging.
#234 (R5 D) MERGED. Note: one local e2e failure unidentified, not recurring (flaky logo-preload suspected); H to quarantine/diagnose e2e flakes.
#235 (K5 part 2 CSS) MERGED.
Task K5: complete (#232 #235 #237; K5-I1 verified by controller: relative inc/dec + addItem test). Carries → K6/K7: price on mount, pending row w/ Remove, focus after Remove; K5-M2 copy dedupe; owner copy 'Updating totals…'.
Task R5: complete (#224 #231 #233 #234 #236). Carries: M1 → R6 (real-browser PDF under sandbox CSP); owner: manual Blob Preview smoke.
K6 ([worktree], opus) and R6 ([worktree], opus) dispatched in parallel — disjoint files (cart page vs rx form).
Phase N plan #239 (N1–N12; 26 provisional rulings; owner blockers DLT 8 templates + Resend domain). Merging.
R6: 5 parts (#238 + local 7e3bb23 4c8cfec 7f6be73 dbcbd28). M1 resolved: Chromium+Firefox render inline PDF under sandbox CSP; Safari untested (owner real-device check). Whole-stack review dispatched.
R6 review: spec ❌, 0C 2I 8M. Ruling (R6 I1): add server idempotent finalise — record stores stagingId (partial unique index), finalise on an already-used slot owned by the caller returns that record (200) instead of 410; client resume matches exactly; a 410 after resume is never success (neutral 'check your prescriptions') — heuristic matching can report a prescription the pharmacist never got — cost if wrong: one index + one lookup on the used-slot path. Also fixes M4. Ruling: budgets.spec product/home JS tests get the fresh-context warm visit like the LCP test — cold first visit reads ~170.9 kB on main and burns the CI retry — cost: none.
Ruling (K6 budget): prerequisite PR perf/search-panel-lazy — lazy-load only the header search suggestion panel + filtering (listbox, index, helpers) on first focus/input; the <input> stays first-load and is never swapped, typed text/IME composition before load is kept (#175 was closed for swapping the input) — buys headroom for K6/K7/O checkout — cost if wrong: first suggestion list appears one chunk later. Part 1 #240 +95 B accepted (315 B ≥ 300 floor). K6 concern 5 (stuck 'Loading your cart…' when session unknown + empty) must be fixed: show empty state when no lines and session not 'in'.
#238 (R6 A) MERGED.
K6 review: spec ❌ (I1 stuck loading), 2M. Part 1 #240 + part 2 clean; part 3 needs K6-I1; M1 signed-in Checkout before CartSync, M2 price() after retries exhausted.
#242 (budget warm visit), #241 (R6 B), #240 (K6 part 1) MERGED.
Ruling (#244): another user's slot stays 410 at finalise (every finalise miss is the same 410, so no existence leak; R5 contract unchanged) — cost: none.
#244 review: ✅, 1I (partial-index query ), 3M; carry C1 → R6 C: accept 200 from finalise, delete recover(), resume on timeout.
K6 #243 (part 2, + legacy-key drop moved to CartSync mount) merging; headroom 313 B. Reorder: perf/search-panel-lazy next (restores headroom), then 3a 3b 3c, then 4.
#244 (idempotent finalise) MERGED.
#245 review ✅ approved (2M: Enter-before-chunk test, retry test). K6 part 3 ✅ approved (2M: signed-in empty flash; page+CartSync concurrent test). Merging #245.
R6 C #246 review: ❌ narrow, 1I (resume 401/400 drops slot → duplicate record), 3M. Fix → [agent].
#246 (R6 C) MERGED after I1-C fix.
#247 (K6 3a) MERGED.
#248 (R6 D) MERGED.
#249 (K6 3b) MERGED.
#251 (K6 3c) MERGED.
K6 part 4 review ✅ approved (2M folded in). Turbopack re-fetches failed chunks (confirmed by e2e) — closes 6c-M1/#245-M2 question.
R6 E review ✅ approved, 3M (E-M1 focus return vs Radix onCloseAutoFocus; E-M2 announce sign-in note on 401; E-M3 test image ratio) — ride in 5c or carry to R7.
#252 (K6 part 4, /cart route) MERGED.
Task K6: complete (#240 #243 #245 #247 #249 #251 #252 #254). Ratchets lowered: product 169,900, home 174,150.
#253 (R6 5b) MERGED. 5c +55 B (account pill returnFocusId) accepted — product headroom ~543 B after 5c.
Task R6: complete (#238 #241 #242 #244 #246 #248 #250 #253 #255). Owner: Safari PDF real-device check; R6 copy list.
R7 dispatched ([worktree], opus) in parallel with K7 (disjoint files).
K7 review ✅ approved, 4M (K7-M1 first click silent while loading; M2 drift test; M3 order test; M4 raw slug in pending row). #256 merging. Ruling: EmptyState compact — R7 #257 owns it; K7 B rebases after #257 and uses it if first-load doesn't grow, else keeps its markup + drift test.
R7 review ✅ approved, 6M. Ruling (EmptyState compact): zero-cost route — no EmptyState prop (error.tsx is first-load, +28 B everywhere); R7 and K7 render compact markup in their lazy modules and share one '.empty--compact' rule in empty.css (owned by whichever lands first: R7 #257) — cost: duplicated ~6 lines of markup, guarded by a drift test.
#257 (R7 A) MERGED. Ruling: K7 hover prefetch dropped (floor) — cost: first drawer open waits one small chunk. Owner-approved model split: Sonnet for pure/UI/docs/tests/small fixes + scoped re-reviews; Opus for money/medical/concurrency tasks and their reviews.
#258 (R7 B1) MERGED.
#259 (K7 B) MERGED.
#260 (R7 B2) MERGED. Note (H): pdf-scan tests return 'corrupt' under local machine load (1 s worker timeout) — CI fine; consider test-only timeout override.
#262 (K7 C) MERGED. Note: machine load avg 30–40 with 5 agents → local flakes; CI clean.
Task K7: complete (#256 #259 #262 #266). Headroom product 320 B, home 315 B.
Task R7: complete (#257 #258 #260 #268). R track COMPLETE. K+R tasks all done → KR8 gate next.
KR8 final review: approved w/ fixes, 0C 3I 12M, 2 ledger fix-now. One fix-wave agent (opus, [worktree]). O5 dispatched (sonnet, [worktree]).

KR8 fix wave: PR A #274 (I1, PDF parse clock starts at worker ready; start-up failures are busy, keep the slot; M6 doc drift), PR B #275 (I2 handoff, I3 rulings and this ledger, M5, M6, M7, M10, M11, M12, the owner copy list in docs/owner/copy-approvals.md), PR C (M2, M3, M4). Carried with reasons in rulings.md "KR8 finish-review carries": M1 (accepted, self-heals), M4 legacy cart key (drop at launch), M7 (P1), M8 and M9 (H), M11 (O and H), M12 (owner copy pick).
