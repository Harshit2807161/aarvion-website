# Phase H (Hardening and Production Readiness) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Aarvion store safe to put in front of real customers. That means a strict Content Security Policy (CSP) and the other security headers on every route class, logs that cannot carry personal data, production gates that refuse a misconfigured build or boot, a Sign out action, the DPDP rights (data download and account deletion that the owner can operate) with retention limits, Lighthouse and axe checks against the §9 targets, the budget-recovery audit, and a production deploy runbook with a smoke script. The plan has 17 tasks, each at most 400 changed lines. Everything the owner has to supply is listed as a gate, not as a task.

**Architecture:**
- **Headers.** One pure module, `src/config/security-headers.ts`, builds every header value from a small route-class table. `next.config.ts` `headers()` maps classes to path patterns. Headers are static, so prerendered pages stay CDN-served (§9: product pages static). There are no nonces, and the proxy (`src/proxy.ts`) stays limited to `/dev/*`. Next.js keeps the first document's CSP across client-side (soft) navigations, so the CSP of every **customer document** is the union of what any soft-reachable customer page needs (Razorpay Checkout.js, the Vercel Blob upload API). Stricter variants apply only where a page is always a fresh document load (`/admin/**`) or where the response is not a page at all (prescription files, the pdf.js frame, APIs).
- **Logs.** One logger, `src/server/log.ts`, writes one JSON line per event. Field values are **allowlisted by shape** (ids, codes, numbers, booleans, error names). Any other string becomes `"[redacted]"`, so names and addresses can never pass, whatever they look like. A pattern scrubber (phones, emails, tokens, keys, OTP-like digits) runs as a second line of defence. A guard test forbids `console.*` in server code outside the logger.
- **Gates.** One pure function, `productionGateProblems()` in `src/server/production-gate.ts`, decides whether a production deploy is allowed. It runs twice: in `pnpm vercel-build` (it fails the build) and in `src/instrumentation.ts` `register()` (it refuses to boot). It is keyed on `VERCEL_ENV === "production"` only, never on `NODE_ENV`. Problems name env keys, never values.
- **Privacy.** `src/server/privacy/` holds three things:
  - the personal-data inventory, the single source of truth for what is kept and for how long, checked against the index registry by a test;
  - a self-serve export;
  - deletion requests that the owner runs from the command line (`pnpm privacy`).

  A daily retention cron deletes prescriptions that no order needs. TTL indexes cover everything else.
- **Quality gates.** axe and 360 px overflow checks run in the existing e2e job on every PR. Lighthouse CI runs against each Vercel Preview deployment from a `deployment_status` workflow.

**Tech Stack:** Next.js 16.4 (`headers()`, `instrumentation.ts`, Cache Components on), React 19.3, TypeScript 6.0 strict, `mongodb` 7.9 + zod 4.6, Vitest 5 (`unit`, `ui`, `int`), Playwright 1.65 + `@axe-core/playwright` (new, devDependency, exact pin), `@lhci/cli` (new, devDependency, exact pin), GitHub Actions, Vercel Cron.

**Spec:**
- `docs/requirements.md` (the authority; there is no separate spec): §5.3 ("Privacy: download my data, request account deletion"), §6 (audit trail), §9 Quality targets (Lighthouse mobile ≥ 90; LCP < 2.5 s; CLS < 0.1; product pages static from the CDN; WCAG 2.2 AA; 360 px through large desktop; SEO and sharing; security list), §10 Compliance (footer facts; DPDP: consent, 18+, data download and deletion, retention limits), §12 (owner inputs).
- `docs/plan/project-plan.md`: the phase row **H** ("security headers and log redaction; privacy rights and retention; Lighthouse CI gate; production gates; production deploy and runbook"), the critical path (… O7 → H4 → H5), "Security and compliance built in" (CSP; no Rx content in logs; consent and retention designed for the DPDP Act), "Performance" (functions in `bom1`; ratchets), "Verification" (Vercel preview with Lighthouse budgets; the **production smoke**: pages load, a real OTP to a team number, a staff COD test order then cancelled, security headers, a Rich Results test, the WhatsApp link preview, Lighthouse) and Stage 6.
- `docs/handoff.md`: "Deploy blockers" 1–10, "Open owner actions" 2–30, the **H** row of "What is next" (every carry is placed below or ruled on), and "Known issues".
- `docs/dev/deploy.md`: "Production gates (phase H, planned)", "Environment variables per scope", "Cron jobs", "Prescription file store", "First deploy (planned)".
- `docs/decisions/rulings.md`: Phase F (index drift before H5; parked minors to H5), K+R plan (`sandbox` CSP on the file route; PDF metadata kept), KR8 carries M1, M4, M8, M9, M11, the K4 part-6 budget ruling, Phase O plan (the Checkout.js CSP ruling; `webhook_events` 90-day TTL), Phase N plan (`MSG91_TEMPLATES`, `EMAIL_FROM`, the `resend.dev` refusal; notifications expire after 90 days), Phase D plan (the viewer CSP and the `/admin-viewer/` headers; `X-Robots-Tag` on `/admin`; `users.status`).
- `docs/dev/testing.md`, `docs/dev/ci.md`; `AGENTS.md` "Business invariants".
- The O, N and D plans, "After this plan → H".
- Code at `main` 23d14d3 (#329).

**Task ids.** This plan's tasks are H1–H17. Older documents say "H4" for the production gates and "H5" for the production deploy and runbook, and this plan keeps both: **H4** is the gate and **H5** is the runbook and smoke script. The actual first deploy is **H17**. The handoff's "carried to H2" (user status, privacy) is **H8–H10** here. O, N, D and P task numbers are those plans' numbers. "P1" is the account phase, which has no plan yet.

## Global Constraints

Every Global Constraint of the Phase O plan applies (and through it the K+R plan's): branching, Conventional Commits with **no `Co-Authored-By` trailer and no "Generated with" line**, the merge gate, the Definition of done, Time, Atomicity, Indexes, Inputs, Secrets, Mocks, Prices, Accessibility/CSS/hydration and Budgets. The ones H tasks touch are restated:
- **≤ 400 changed lines per PR** (`pnpm pr-size origin/main`), Markdown included. Only `docs/superpowers/**`, `docs/decisions/**`, the lockfile, `data/**`, `public/**`, binaries and `// @generated shadcn` files are excluded. Over the cap, split at the seam the task names onto a fresh branch from `origin/main`. Never trim tests or meaningful docs to fit, and never touch the guard.
- **Definition of done:** tests first. Then `pnpm lint && pnpm typecheck && pnpm test:unit && pnpm test:int && pnpm build`, then `pnpm db:up && MONGODB_DB=aarvion_e2e pnpm db:indexes && MONGODB_DB=aarvion_e2e pnpm seed && pnpm test:e2e`. Also: a `CHANGELOG.md` line under `## [Unreleased]` ending with the PR number; `docs/dev/**` updated (in `architecture.md`, only your own files' bullets, collection rows and rate-limit keys); a ruling in `docs/decisions/rulings.md` for any rule that changes.
- **Never weaken an existing guard.** `isMockForbidden()`, `getSiteEnv()`'s production `APP_URL` check, `vercelBuildProblems()`, `requireDevRoute()` and the `/dev/*` proxy 404, `assertCronAuth()`, the rx file route's headers, `route-config.test.ts`, `server-imports.test.ts`, `budgets.spec.ts` (ratchets only go down) and `e2e-console` (no console errors) stay as strict or get stricter. A gate added here may only add refusals.
- **Strict by default:** a route that no class names gets the strict customer-document CSP (pages) or the API policy (`/api/**`). A host joins an allowlist only with a ruling that names the feature needing it. Never `*`, never a scheme-only source (`https:`), never `'unsafe-eval'` outside `next dev`.
- **Routes:** mutations call `assertSameOrigin(req)` inside `withErrors`. Every GET handler's first statement is `await connection()`. Per-user responses use `jsonResponse` (`no-store`). Cookies are read from `req.headers`. Cron routes call `assertCronAuth(req)`. Customer routes merge `sessionRefreshHeaders(auth)`.
- **Logs:** from H3 on, server code logs only through `log` (`src/server/log.ts`). An event is a string literal, and fields are ids, codes, numbers, booleans or error names. Never log a name, phone, email, address, OTP, token, key, URL query, file key, file bytes, note or prescription content, not even masked.
- **DPDP:** deletion never removes a record the law needs (an order, and a prescription an order references) and never keeps one it does not. Every privacy action is audited, with ids and counts only.
- **Secrets (public repo):** `CRON_SECRET`, the Vercel bypass secret and every provider key live only in Vercel and GitHub secrets. Workflow logs and artifacts never contain them (the Lighthouse job uploads no report).
- **Model split (owner, 2026-11-29):** Opus for H1, H4, H9 and H10 and their reviews (security, and the deletion of medical data). Sonnet for the rest.

Business values, used verbatim:
- **Customer-document CSP** (`store`; every page outside `/admin/**`):
  `default-src 'self'; script-src 'self' 'unsafe-inline' https://checkout.razorpay.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https://vercel.com/api/blob/; frame-src 'self' https://api.razorpay.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; manifest-src 'self'`, plus `upgrade-insecure-requests` when `VERCEL_ENV` is set. `next dev` adds `'unsafe-eval'` to `script-src` and `ws:` to `connect-src`. If the H1 spike shows that Next 16.4's inline bootstrap runs without `'unsafe-inline'`, `script-src` becomes `'self' 'sha256-<FILM_FLAG_SCRIPT>' https://checkout.razorpay.com`. That choice is recorded in the H1 PR.
- **Admin-document CSP** (`admin`; `/admin/:path*`): the store policy with `script-src 'self' 'unsafe-inline'` (the same spike rule), `connect-src 'self'` and `frame-src 'self'`.
- **pdf.js frame** (`/admin-viewer/:path*`, D16's ruling, verbatim): `default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; font-src 'self' data:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'`, with `X-Frame-Options: SAMEORIGIN`, `Access-Control-Allow-Origin: *` and `Cross-Origin-Resource-Policy: cross-origin`.
- **Prescription files** (`/api/prescriptions/:id/file`, `/api/admin/prescriptions/:id/file`): the route's own headers, unchanged: `sandbox; default-src 'none'; img-src 'self'`, `nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `Cache-Control: private, no-store`. No config entry sets any of those keys on these paths.
- **API CSP** (`/api/:path*` otherwise, and `/media/:path*`): `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`.
- **Every response:** `Strict-Transport-Security: max-age=63072000; includeSubDomains` (no `preload`); `X-Content-Type-Options: nosniff`; `Referrer-Policy: strict-origin-when-cross-origin` (the file routes keep `no-referrer`); `Permissions-Policy: camera=(), microphone=(), geolocation=(), usb=(), payment=(self "https://api.razorpay.com")`; `Cross-Origin-Opener-Policy: same-origin-allow-popups`; `X-Frame-Options: DENY` (the frame keeps `SAMEORIGIN`); no `X-Powered-By` (`poweredByHeader: false`).
- **Inline scripts allowed** (`dangerouslySetInnerHTML`): `FILM_FLAG_SCRIPT` (`src/components/film/film-root.tsx`), the cart-known JSON (`type="application/json"`, `src/components/shell/store-chrome.tsx`) and the product JSON-LD (`type="application/ld+json"`, `src/app/(store)/product/[slug]/page.tsx`). Nothing else.
- **Log shapes kept:** ObjectId `^[0-9a-f]{24}$`; order number `^AAR-\d{4}-\d{5,}$`; gateway id `^(pay|order|rfnd|evt)_[A-Za-z0-9]{8,32}$`; code `^[a-z][a-z0-9_.:-]{0,63}$`; error name `^[A-Z][A-Za-z0-9]{0,63}$`; reference `^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9_-]{8,24}$`. Field keys `^[a-zA-Z][a-zA-Z0-9_]{0,39}$`. Event `^[a-z][a-z0-9 _.:-]{0,79}$`. The redaction mark is `"[redacted]"`.
- **Scrubbed patterns** (event text and kept values): Indian mobile `(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)`; email `[^\s@]+@[^\s@]+\.[^\s@]+`; six-digit run `(?<!\d)\d{6}(?!\d)` (OTP or pincode); hex ≥ 32 `[0-9a-fA-F]{32,}`; base64url ≥ 32 `[A-Za-z0-9_-]{32,}`; `rzp_(test|live)_[A-Za-z0-9]+`; `Bearer\s+\S+`; `mongodb(\+srv)?://\S+`.
- **Production gate keys** (each one a problem when it fails, with `VERCEL_ENV=production`): `PENDING_ROUTES` (non-empty); `APP_URL` (unset, not a URL, not `https:`, or host `localhost`, `127.0.0.1`, `[::1]`, `0.0.0.0` or `*.localhost`); `MONGODB_URI` (unset); `MONGODB_DB` (not exactly `aarvion_prod`, or the URI path names another database); `CRON_SECRET` (unset or < 32 characters); `OTP_PEPPER` (unset or < 32); `SMS_PROVIDER` (unset or `mock`); `EMAIL_PROVIDER` (unset or `mock`); `PAYMENTS_PROVIDER` (unset or `fake`); `ALLOW_MOCKS_IN_PROD_BUILD` (set); `ONLINE_PAYMENTS_PREVIEW` (set); `RAZORPAY_KEY_ID` (with `razorpay`: unset, or `rzp_test_` while `SITE_CONFIG.onlinePayments`); `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (with `razorpay`: unset); `MSG91_TEMPLATES` (with `msg91`: not JSON or no `otp`); `EMAIL_FROM` (with `resend`: unset or at `resend.dev`); `FILE_STORE` (not `blob`); `BLOB_READ_WRITE_TOKEN` (unset); `DEBUG`/`NEXT_PUBLIC_DEBUG` (contains `blob`); `SITE_CONFIG` (any `pendingLegalFields()`).
- **Retention:** `otp_challenges`, `sessions`, `rate_limits`, `rx_staging`, `dev_outbox`, `fake_payments`: their existing TTLs. `webhook_events` 90 days (O). `notifications` 90 days (N5). `audit_logs` 8 years (`AUDIT_TTL_SEC = 252_460_800`, index `at_ttl`). `carts` 180 days after the last change (`CART_TTL_SEC = 15_552_000`, index `updatedAt_ttl`). `privacy_requests` 3 years after closing (`PRIVACY_REQUEST_TTL_SEC = 94_672_800`, index `closedAt_ttl`). `prescriptions` that are not `pending`, are older than 2 years (`RX_RETENTION_MS = 63_115_200_000`) and that no order references: deleted by the retention cron. `orders` and `users`: kept (no automatic deletion in v1).
- **Privacy limits:** export 5 per user per 24 h (`privacy:export:<userId>`); deletion requests 3 per user per 24 h (`privacy:request:<userId>`); one open deletion request per user.
- **Retention cron:** `GET /api/cron/retention`, schedule `41 2 * * *` (08:11 IST), `maxDuration = 60`, at most 200 prescriptions a run, no new deletion after 50 s.
- **Lighthouse (mobile preset, 3 runs, median):** performance ≥ 0.90, accessibility ≥ 0.95, best-practices ≥ 0.90, seo ≥ 0.90, `largest-contentful-paint` ≤ 2500 ms, `cumulative-layout-shift` ≤ 0.1, `total-blocking-time` ≤ 200 ms. URLs: `/`, `/category/cardiology`, `/product/sacuwin-100`, `/login`, `/cart`, `/legal/privacy`.
- **axe:** tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa`; zero violations; viewports 360×740 and 1440×900. **360 px:** `document.documentElement.scrollWidth <= 360` on every start page.
- **First-load JS ratchets:** product 169,900 B, home 174,150 B (they only go down; H15 lowers them to measured + 600 B).

## Review Focus

1. **A shopper soft-navigates from the home page to the cart, checkout and Pay (Razorpay), or to `/account/prescriptions` and uploads to Blob.** The first document's CSP governs the whole visit. Expected: Checkout.js loads, its frame opens and the Blob `PUT` is allowed, with no `securitypolicyviolation` event. Test: Task H2 (Playwright follows client links from `/`, records `securitypolicyviolation` events and asserts none, and asserts the first document's CSP lists both hosts).
2. **A route no class names:** a new page, `/order/[number]`, the 404 page, an error page, `/_next/image`, `/media/products/…`, or a route added by a later phase. Expected: pages get the store CSP and `/api/**` gets the API policy. Nothing is ever without a CSP or `frame-ancestors`. Tests: Task H1 (a classifier test that walks every `src/app/**/{page,route}.ts(x)` and asserts it maps to a class); Task H2 (a request to a made-up path and to `/_next/image`).
3. **A log call carrying a customer's name, phone, email, address, OTP, session token, Razorpay key or a Mongo URI**, as a field value, inside an error message, or pasted into the event text. Expected: `[redacted]`, and no other trace. Test: Task H3 (a table of 14 inputs through `log.info` and `log.error` with a captured console).
4. **A Preview env copied wholesale into Production** (mocks, test keys, `aarvion_preview`, a `localhost` `APP_URL`, no `CRON_SECRET`), or a production build whose `MONGODB_DB=aarvion_prod` while `MONGODB_URI`'s path names `aarvion_preview`. Expected: the Vercel build fails, listing every failing key and no value, and a boot with the same env refuses in `register()`. Test: Task H4.
5. **A deletion request runs while the same customer places an order, or retention runs while an order references an old prescription.** Expected: the erase refuses with `open_orders`, or the placement fails, and never both commit. No prescription that an order references is ever deleted. Tests: Task H9 (parallel `eraseUser` and `placeOrder`, 20 rounds, invariant after each); Task H10 (an Rx referenced by a delivered order survives the run, while an unreferenced rejected one is deleted with its file).

## Decisions taken in this plan (rulings; override any)

Each line is "Ruling: what — why — cost if wrong". They are copied into `docs/decisions/rulings.md` ("Phase H plan (provisional)") in the docs PR that commits this plan. All are provisional and await the owner. Where one changes an earlier ruling, the later line wins.

**Security headers**
- Ruling: headers are static, from `next.config.ts` `headers()` built by `src/config/security-headers.ts`, with no nonces and no proxy on every request — Next applies nonces only to dynamically rendered pages, and §9 wants product pages static from the CDN; a proxy on every request also adds latency — cost if wrong: the CSP needs `'unsafe-inline'` in `script-src` (next ruling).
- Ruling: `script-src` carries `'unsafe-inline'` on documents unless the H1 spike shows that Next 16.4's inline RSC bootstrap runs without it. The H1 PR records the spike's result, and the hashed variant (`'sha256-…'` of `FILM_FLAG_SCRIPT`) replaces it when possible. Everything else stays strict: `object-src 'none'`, `base-uri 'none'`, `form-action 'self'`, `frame-ancestors 'none'`, a host allowlist in `connect-src` (it limits exfiltration), no `'unsafe-eval'`, and a test that allows only three `dangerouslySetInnerHTML` sites — the App Router writes its flight data as inline scripts that differ per page and per request, so build-time hashes cannot cover them on prerendered pages — cost if wrong: an injected inline script would run. React escaping and the inline-script allowlist are the defence.
- Ruling: one CSP for every customer document (store, cart, checkout, account, login, legal) is the union of their needs: Razorpay (`script-src https://checkout.razorpay.com`, `frame-src https://api.razorpay.com`, the O ruling) and the Blob upload API (`connect-src https://vercel.com/api/blob/`, KR8 M8, the host `@vercel/blob` 2.9 posts to). Next keeps the first document's CSP across soft navigations, so a per-page variant would break Pay or the upload after a client-side link — cost if wrong: the home page may load scripts from one Razorpay host it does not need.
- Ruling: `/admin/**` gets a stricter document CSP (no Razorpay, no Blob, `frame-src 'self'` for the viewer, D's "After this plan → H"). It is a strict subset of the store policy, so a staffer who arrives by a soft navigation from `/login?next=/admin` runs under the store policy and loses nothing — cost: none.
- Ruling: `style-src` keeps `'unsafe-inline'` — React `style` props (rails, segmented control, cart line, brand mark) and Razorpay's injected styles need it, and style injection is low risk without script — cost if wrong: CSS-based data exfiltration stays possible, bounded by `connect-src`.
- Ruling: the prescription file routes and `/admin-viewer/**` are excluded from every `next.config.ts` entry that sets a header those routes set themselves, so each response carries exactly one CSP, and the route's own value wins. A test asserts exactly one header — when Next merges config headers and route headers, it is unclear which value wins for the same key — cost: none.
- Ruling: HSTS is `max-age=63072000; includeSubDomains`, without `preload` — preload is hard to undo and needs the owner's own apex domain (owner gate G1) — cost if wrong: first visits before HSTS caches are not pinned to HTTPS (Vercel redirects them anyway).
- Ruling: `Permissions-Policy` turns off camera, microphone, geolocation and USB, and allows `payment` for self and Razorpay. Prescription photos use `<input type="file" capture>`, which opens the OS picker and needs no camera permission — cost if wrong: a later in-page camera feature needs `camera=(self)`.
- Ruling: `Cross-Origin-Opener-Policy: same-origin-allow-popups`, not `same-origin`, because Razorpay opens UPI and netbanking popups — cost: none.
- Ruling: no CSP reporting endpoint in v1. Violations are found by the e2e `securitypolicyviolation` listener and the Preview smoke — a report endpoint is an unauthenticated write sink on a public site — cost if wrong: a production-only violation is invisible until someone reports a broken page.
- Ruling: `poweredByHeader: false` — it advertises the framework for no benefit — cost: none.

**Logs**
- Ruling: the logger keeps a string field only if it matches one of six shapes (ObjectId, order number, gateway id, code, error name, reference) and replaces any other string with `"[redacted]"`. The pattern scrubber is the second line, not the first — no regex recognises a name or an address, but a shape allowlist never lets one through — cost if wrong: a useful free-text value (a courier name) is redacted, and the call site logs a code instead.
- Ruling: `log.error(event, err)` records `err.name`, plus `err.code` when it matches the code shape, never `message` or `stack`. The one exception is `EnvError`, whose message names keys only and is still scrubbed (the health route relies on it) — cost if wrong: a debugging session needs a local repro.
- Ruling: a guard test (`src/server/log-guard.test.ts`) fails on `console.` in any non-test `src/**` file except `src/server/log.ts` and files whose first statement is `"use client"` (browser error boundaries log `name` and `digest` to the visitor's own console). ESLint's `no-console` mirrors it for editor feedback. While H7 migrates, the existing files sit on a ratchet list that may only shrink — a test survives `eslint-disable` comments; a lint rule alone does not — cost: none.
- Ruling: CLI scripts under `scripts/` keep `console` (it is their user interface), but they never print a phone, email or name: `pnpm staff` and `pnpm privacy` print ids only — cost: none.

**Production gates**
- Ruling: the gate keys on `VERCEL_ENV === "production"`, never `NODE_ENV` — Preview builds also run with `NODE_ENV=production` (deploy.md) — cost: none.
- Ruling: the gate runs in `pnpm vercel-build` (it fails the deploy) and again in `instrumentation.ts` `register()` on the Node runtime (it refuses to serve). Both call the same pure `productionGateProblems()` — the build catches it before traffic, and the boot check covers an env edited after the build without a redeploy — cost if wrong: a misconfigured production function crashes on boot instead of serving a broken store, which is the intent.
- Ruling: `SMS_PROVIDER`, `EMAIL_PROVIDER` and `PAYMENTS_PROVIDER` must be **set explicitly** in production. Their schema defaults (`mock`, `mock`, `fake`) count as a refusal at build time, on top of `isMockForbidden()` at run time — today a production scope that forgets them builds and then fails every login — cost: none.
- Ruling: a `rzp_test_` key is refused only while `SITE_CONFIG.onlinePayments` is true. A COD-only launch with test keys stays possible — O's "After this plan → H" — cost if wrong: none; online payment is off in that case.
- Ruling: "no active admin on the production database" (D's carry) is a smoke-script check and a runbook step, not a boot check — `register()` must not open a database connection on every cold start — cost: a production database with no admin is caught by H5's smoke, not by the boot.
- Ruling: the gate refuses a production build while `PENDING_ROUTES` is non-empty, so go-live also depends on O17 (`/checkout`) and P1 (`/account`) — this is the deploy-blocker-6 rule, and a store whose Account button 404s is not launchable — cost: none.
- Ruling: P1 has no plan, so H owns the Sign out action (Task H6): a `SignOutButton` on `/account/prescriptions` now, exported for P1's `/account`. On sign-out it posts the logout, removes the guest cart key and does a full `location.assign("/")`, which drops every per-user client state (the cart store, `RxPage`'s list: the R7 M6 carry) — the prototype puts Sign out on the account page (`account.html` `data-signout`), and putting a menu in the header would spend first-load JS that the ratchets do not have — cost if wrong: P1 adds a header entry later. It costs about 300 B of first-load JS.

**Privacy and retention**
- Ruling: data download is self-serve and immediate: `GET /api/account/privacy/export` returns a JSON attachment of the customer's own data (account, consents, addresses, orders, prescription metadata, cart, notification metadata). Prescription files are not inside it, because the customer can already open each one from `/account/prescriptions` — the owner never handles a customer's data by hand, and a medical file in an email attachment is a disclosure risk — cost if wrong: one more section in the JSON.
- Ruling: deletion is a request (`POST /api/account/privacy/delete-request`) that the owner runs from the command line (`pnpm privacy erase --request <id> --confirm <userId>`), not an instant button — §5.3 says "request account deletion"; legal holds (open orders, statutory records) need a human; and an accidental tap must not destroy an account — cost: the customer waits for the owner, and the runbook asks for 30 days at most.
- Ruling: an erase deletes the `users` document (identifiers, name, addresses, consents), every session, the cart, the user's notifications and every prescription **no order references**, with their files. It keeps orders (lines, totals, the address snapshot: the sale record) and prescriptions an order references (the Schedule H dispensing record), and the audit rows (ids only). It refuses `open_orders` while any order is not `delivered` or `cancelled`, and `staff_account` for any non-customer role (demote with `pnpm staff` first) — DPDP §8(7) allows keeping what other law requires, and GST and the Drugs Rules require these — cost if wrong: the owner's lawyer narrows or widens the kept set (owner gate G9). Hard-deleting the user also means the same phone can sign up again as a new account.
- Ruling: retention periods (provisional, awaiting owner action 23): audit 8 years (with the GST record of the orders it explains); prescriptions that are not pending, are older than 2 years and that no order references: deleted; carts 180 days idle; closed privacy requests 3 years; webhook events and notifications 90 days (O, N); orders and users kept. TTL indexes do the work, except for prescriptions, which need the "no order references it" check and a file delete, so a cron does them — cost if wrong: one constant each in `src/server/privacy/inventory.ts`.
- Ruling: retention never deletes a `pending` prescription. Placement accepts a pending Rx (O6), so deleting one could race a checkout. Only `rejected` (final) or `approved` with 6-month validity long gone can be deleted, and neither can be attached to a new order, so the cron needs no lock against placement — cost: an Rx no pharmacist ever reviewed stays until reviewed.
- Ruling: the personal-data inventory (`PERSONAL_DATA`) lists every collection in the index registry, with its retention. A test fails when a new collection is registered without an entry, or when a TTL entry and its index disagree. Once the owner approves the periods (`RETENTION_NOTICE_APPROVED = true`), the privacy page renders "How long we keep each kind of data" from the same inventory. Until then it stays `<Pending />` — this is the privacy notice consistency check: one source for the code and the notice — cost: none.
- Ruling: PDF metadata (author, creator) stays in stored prescriptions — re-saving would break an e-prescription's digital signature (the K+R parser ruling), and the file is only ever served to its owner and pharmacists. This closes the K+R "listed for phase H" line, and the compressed-stream half is already covered by the pdf-lib parser (object-stream members included) — cost if wrong: a pharmacist's viewer could show a doctor's software name.

**Quality gates**
- Ruling: axe and the 360 px check run in the existing `e2e` job (every PR, required). Lighthouse runs on Vercel Previews in a new `lighthouse` workflow triggered by `deployment_status`. It becomes a required check only when the owner adds it to branch protection (owner gate G12), and `scripts/merge-gate.sh` gains it in the same change — Lighthouse needs a real deployment, which CI cannot build — cost: until then, a Lighthouse regression is visible but does not block a merge.
- Ruling: the Lighthouse job uploads no report and posts no comment. It prints the assertion summary only — `x-vercel-protection-bypass` sits in the report's `configSettings`, and artifacts on a public repo can be downloaded by anyone — cost: someone debugging a failure re-runs Lighthouse locally against the Preview.
- Ruling: the Lighthouse accessibility bar is 0.95, not 1.0. The strict accessibility gate is axe with zero violations on every start page at two widths — Lighthouse's score weights audits, and axe is the actual rule set — cost: none.
- Ruling: H15 (budget recovery) waits until O, N and D have merged their store-side changes, then lowers both ratchets to the measured value + 600 B (the K6 rule). The audit targets the framework chunk (React DOM and the Next client baseline, about 118 kB) — lowering the ratchets before the last first-load change would leave nothing to recover — cost: about 300 B of headroom until then.
- Ruling: functions run in `bom1` (`vercel.json` `"regions": ["bom1"]`, the project plan's Performance line), set in H5 with a test pinning `vercel.json` — cost if wrong: one line, and the Atlas region must match.

**Carried items**
- Ruling: index drift detection (the F ruling "before H5") is `pnpm db:indexes --check`. It compares live index options with the registry, exits 1 on drift and changes nothing. H5's runbook runs it before every deploy — cost: none.
- Ruling: image re-encodes get a per-process queue of one, shared by prescription photos and D11's product photos, plus `sharp.concurrency(1)` (KR8 M9). Preview measurement is part of H17's smoke — cost if wrong: uploads queue a little under a burst.
- Ruling: the KR8 M4 legacy-key cleanup (`CART_UI_STORAGE_KEY`, `forgetLegacy`) is removed in H5, as the launch checklist says — cost: none.
- Ruling: KR8 M1 (a thrown `HttpError` after `requireUser` answers without the refresh header) stays accepted. H adds no auth hook to `withErrors` — cost: cosmetic, and it self-heals.
- Ruling: Vercel BotID (the project plan's "rate limits and BotID") is not in H v1. The OTP send and verify limits, the per-identifier caps and the lockout are the defence, and BotID needs a client script and Pro features that cannot be tested before the owner's Vercel account exists — cost if wrong: SMS pumping costs money before someone notices. H17 watches the OTP send volume for its first week.

## Owner gates (not agent tasks)

Each gate blocks the task named. An agent can prepare for a gate but cannot clear it. The numbers in brackets are the handoff's owner actions.

| Gate | What the owner supplies or does | Blocks |
| --- | --- | --- |
| G1 | A domain [2], and whether to add HSTS `preload` once it is the apex | email OTP and notifications; H17 |
| G2 | DLT registration with MSG91 (entity, header, the 8 templates verbatim, the site URL whitelisted) [3] | real SMS; H17's OTP smoke |
| G3 | A Vercel Pro team linked to the repo [4]; Deployment Protection on for Previews; a separate bypass secret as `LHCI_BYPASS_SECRET` in the GitHub Environment `lighthouse` (default branch only; superseded the plan's `VERCEL_AUTOMATION_BYPASS_SECRET` repo secret, H14) | Previews, crons (10-minute and 1-minute), H14, H17 |
| G4 | MongoDB Atlas, Mumbai, with Preview and Production databases seeded and indexed [5, 26] | H14, H17 |
| G5 | Two private Vercel Blob stores (Preview, Production; `bom1` if offered), `FILE_STORE=blob` per scope [25]; data residency decision | uploads; H17 |
| G6 | Razorpay live keys after KYC, automatic capture, the webhook and its secret [6]; then the `SITE_CONFIG.onlinePayments` flip | online payments (COD can launch without it) |
| G7 | Drug licence numbers, registered pharmacist, grievance officer, GSTIN, customer care phone and email [7]; legal confirmation for selling Schedule H online [9] | the H4 gate's `SITE_CONFIG` check; launch |
| G8 | Privacy policy: data storage location and retention periods (approve this plan's provisional periods or change them) [23]; terms of use: liability and governing law [24]; a legal review of both | `RETENTION_NOTICE_APPROVED`; launch |
| G9 | A lawyer's confirmation of what an erase keeps (orders, referenced prescriptions, audit) | H9's kept set |
| G10 | Copy approvals: [owner/copy-approvals.md](../../owner/copy-approvals.md) plus H's new strings (Sign out, the privacy export and deletion-request copy) [30] | launch |
| G11 | The Safari / iOS and Android Chrome check of the prescription file view [29], and the Preview upload smoke [28] | H17 |
| G12 | Add `lighthouse` to branch protection's required checks (a repo-settings change: owner only) | H14 becoming a merge gate |
| G13 | A team phone number and email for the production OTP smoke, and a staff account granted with `pnpm staff` on `aarvion_prod` | H17 |
| G14 | The GST invoice issuer and HSN codes [8] | D23 (not H), noted because §5.6's invoice download stays open at launch |

## File Structure

```
src/config/security-headers.ts   route classes, CSP builder, header table (pure; imported by next.config.ts)
src/config/security-headers.test.ts
next.config.ts                   headers(), poweredByHeader: false
src/server/log.ts                logger, shape allowlist, scrubber
src/server/log.test.ts  src/server/log-guard.test.ts
src/server/production-gate.ts    productionGateProblems(), assertProductionReady()
src/instrumentation.ts           register() → assertProductionReady
scripts/vercel-build-gate.ts     + productionGateProblems when VERCEL_ENV=production
src/components/auth/sign-out-button.tsx   (+ api.ts signOut)
src/server/privacy/inventory.ts  PERSONAL_DATA, retention constants
src/server/privacy/export.ts     buildExport()
src/server/privacy/requests.ts   privacy_requests store
src/server/privacy/erase.ts      eraseUser()
src/server/privacy/retention.ts  runRetention()
src/app/api/account/privacy/export/route.ts
src/app/api/account/privacy/delete-request/route.ts
src/app/api/cron/retention/route.ts
scripts/privacy.ts               pnpm privacy list | erase | refuse
scripts/db-indexes.ts            --check (drift)
src/server/images/queue.ts       per-process re-encode queue
e2e/headers.spec.ts e2e/a11y.spec.ts
.github/workflows/lighthouse.yml lighthouserc.json
scripts/prod-smoke.ts            pnpm smoke:prod <url>
docs/dev/runbooks/deploy-to-production.md  handle-a-privacy-request.md
docs/dev/performance.md          the framework-chunk audit
```

New collection: `privacy_requests`. New indexes: `audit_logs.at_ttl`, `carts.updatedAt_ttl`, `privacy_requests.userId_open_unique`, `privacy_requests.closedAt_ttl`, `privacy_requests.userId_createdAt_id` (`{ userId: 1, createdAt: -1, _id: -1 }`, serves `getDeleteRequest`; replaces #417's `userId_createdAt`, dropped by hand), `prescriptions.status_createdAt` already exists (R4), and the retention scan uses it.

**Interfaces relied on from Phase O** (on `main` at 23d14d3 unless marked; if a name changes, the H task adapts and records it in its PR):
- `src/server/orders/orders.ts`: `ORDERS_COLLECTION`, `OrderDoc` (`userId`, `number`, `status`, `lines` with `name`, `packLabel`, `qty`, `unitPaise`, `totals`, `address`, `rxId`, `payment.method`, `payment.status`, `statusHistory`, `createdAt`), `listOrdersForUser(userId, limit)`, index `rxId_status`. Placement (O6) inserts the order and clears the cart (a write to the `carts` document) in one transaction, and `lockRev` `$inc`s the attached Rx.
- `src/server/orders/payments-config.ts`: `onlinePaymentsEnabled()`.
- `src/server/security/cron-auth.ts`: `assertCronAuth(req)`; `src/server/env.ts`: `getCronSecret()`.
- `src/server/payments/webhook-events.ts`: index `receivedAt_ttl` (90 days).
- O17 (not on `main`): Checkout.js is injected from `https://checkout.razorpay.com/v1/checkout.js` only when the customer presses Pay, and opens its frame from `https://api.razorpay.com`. Removing `/checkout` from `PENDING_ROUTES` is O17's.

**Interfaces relied on from Phase N** (none on `main` yet):
- N3/N4: env `SMS_PROVIDER=msg91` with `MSG91_AUTH_KEY`, `MSG91_SENDER_ID`, `MSG91_TEMPLATES` (JSON with an `otp` key); `EMAIL_PROVIDER=resend` with `RESEND_API_KEY`, `EMAIL_FROM`. N4's `resend.dev` refusal stays. H4 repeats it at build time.
- N5: `NOTIFICATIONS_COLLECTION = "notifications"`, `NotificationDoc.userId`, `expiresAt` TTL (90 days). Export lists `{ type, channel, status, createdAt }`, and erase deletes by `userId`. Both skip the collection when it is absent from the registry.
- N7/N8: `FileStore.list` and the hourly sweep (`GET /api/cron/sweep`), which deletes `rx/` keys with no `prescriptions` record. It backs up H9's and H10's best-effort file deletes.
- `vercel.json` gains N's crons (`/api/cron/notify` every minute, `/api/cron/sweep` at `23 * * * *`). H10 adds one entry beside them.

**Interfaces relied on from Phase D** (none on `main` yet):
- D2: `AUDIT_ACTIONS` (the runtime tuple behind `AuditAction`). H adds `privacy.export`, `privacy.request`, `privacy.erase`, `privacy.refuse`, `retention.run`. If D2 has not merged, H extends the `AuditAction` union and D2 carries the strings into its tuple. D2's `users.status` and `UserDoc.staff`: the erase refuses any `role !== "customer"`.
- D5: `GET /api/admin/prescriptions/[id]/file` sets the same headers as the customer file route.
- D11: `GET /media/products/[slug]/[file]` (public images: the API CSP class); `sharp` product re-encode joins H12's queue.
- D14/D16: the `X-Robots-Tag` entries for `/admin/:path*` and `/api/admin/:path*`, and the `/admin-viewer/:path*` entry (CSP above, `Access-Control-Allow-Origin: *`, `Cross-Origin-Resource-Policy: cross-origin`). They live in `next.config.ts`. H1 moves any that exist into the header table **unchanged**, with a test pinning them. If D lands after H1, D adds them to the table instead.
- D3: `pnpm staff list` (H5's smoke uses it to check for an active admin).

**Interfaces relied on from P1** (no plan yet; P1 adapts to these names):
- P1 builds `/account` with a Privacy tab that calls `GET /api/account/privacy/export` and `POST`/`GET /api/account/privacy/delete-request`, and places H6's `<SignOutButton />` on the profile tab. P1 deletes `"/account"` from `PENDING_ROUTES`. H4's gate then passes. P1 wraps `/account/prescriptions` in its tabs and keeps the button there.

**Order and parallelism** (each arrow means "merged before"):
- **Wave 1, now, beside O, N and D:** **H1** (header module and config) → **H2** (header e2e). **H3** (logger and guard) → **H7** (migrate the call sites). **H4** (production gates). **H6** (Sign out). **H8** (export) → **H9** (deletion requests and erase) and **H10** (retention and inventory). **H11** (index drift). **H12** (image queue). **H13** (axe and 360 px).
- **Wave 2:** **H14** (Lighthouse CI) needs G3 and G4 for a Preview to test, but its config and workflow can merge earlier and simply never trigger. **H15** (budget recovery) after O17–O19, N10 and D14 merge. **H5** (runbook and smoke script) after H1–H4.
- **Wave 3:** **H16** (finish review) after H1–H15. **H17** (production deploy and smoke) after H16, O, N, D and P1, and owner gates G1–G13 (G6 only for online payments).
- Hotspots (merge serially, and merge `origin/main` before the last push): `next.config.ts` (H1; D11, D14, D16), `vercel.json` (H5, H10; N6, N8), `src/server/audit.ts` (H8, H9, H10; D2), `scripts/vercel-build-gate.ts` (H4), every file H7 touches (O, N and D change the same services), CHANGELOG and `architecture.md` (all).

---

### Task H1: Security header module and config (PR `feat/security-headers`, Opus)

**Files:**
- Create: `src/config/security-headers.ts`, `src/config/security-headers.test.ts`, `src/config/route-classes.test.ts`, `src/config/inline-scripts.test.ts`.
- Modify: `next.config.ts` (`headers()`, `poweredByHeader: false`), `scripts/next-config.test.ts`, `docs/dev/architecture.md` (security-headers row), `docs/dev/deploy.md` (replace "No security headers"), `AGENTS.md` (Business invariants: "headers come from `security-headers.ts`; a new third-party host needs a ruling"), `CHANGELOG.md`.

**Interfaces:**
- Consumes: `FILM_FLAG_SCRIPT` (`src/components/film/film-root.tsx`).
- Produces:
  - `type RouteClass = "store" | "admin" | "adminViewer" | "rxFile" | "api"`.
  - `buildCsp(cls: Exclude<RouteClass, "rxFile">, opts: { dev: boolean; onVercel: boolean; inlineMode: "unsafe-inline" | "hash" }): string` (directives in the order given in Business values, joined with `"; "`).
  - `INLINE_MODE: "unsafe-inline" | "hash"` (set by the spike).
  - `securityHeaderRules(opts: { dev: boolean; onVercel: boolean }): { source: string; headers: { key: string; value: string }[] }[]`, which `next.config.ts` `headers()` returns as is. The order: (1) common headers on every path except the two file routes (HSTS, nosniff, Referrer-Policy, Permissions-Policy, COOP, `X-Frame-Options: DENY`); (2) store CSP on every path except `/api/`, `/admin`, `/admin-viewer/`, `/media/`; (3) admin CSP on `/admin/:path*`; (4) the viewer entry; (5) API CSP on `/api/:path*` and `/media/:path*` except the file routes; (6) D's `X-Robots-Tag` entries, moved unchanged if present.
  - `classify(path: string): RouteClass` (the same patterns, for tests and H5's smoke).

- [ ] **Step 1: Spike (no commit).** Build with `script-src 'self' 'sha256-<FILM_FLAG_SCRIPT>'` and load `/`, `/product/sacuwin-100` and `/cart` in Playwright. Record whether hydration completes (the cart pill is interactive) with no `securitypolicyviolation`. Set `INLINE_MODE` to `"hash"` if it does, otherwise `"unsafe-inline"`, and paste the result into the PR body.
- [ ] **Step 2: Write the failing tests.**
  - `security-headers.test.ts`: `buildCsp("store", { dev: false, onVercel: true, inlineMode: "unsafe-inline" })` equals the Business-values string plus `; upgrade-insecure-requests`. With `onVercel: false` the upgrade is absent. With `dev: true`, `script-src` contains `'unsafe-eval'` and `connect-src` contains `ws:`. No production policy contains `'unsafe-eval'`, `*`, ` https:;` or `http:`. `buildCsp("admin", …)` has no `razorpay` and no `vercel.com`, and has `frame-src 'self'`. `"hash"` mode puts the `sha256-` of `FILM_FLAG_SCRIPT` (computed in the test with `node:crypto`) in `script-src` and no `'unsafe-inline'` there. The viewer CSP equals D16's string byte for byte. Every rule sets `frame-ancestors` (CSP) or `X-Frame-Options`.
  - `route-classes.test.ts` (**Review Focus 2**): walk `src/app/**/{page.tsx,route.ts}` and turn each into a URL path (strip route groups, `[x]` → `x1`). `classify()` gives `rxFile` for exactly the two file routes, `api` for every other `/api/…`, `adminViewer` for `/admin-viewer/…`, `admin` for `/admin` and `/admin/…`, and `store` for every other page or route (including `/dev/*`). Also: `classify("/order/AAR-2611-00042") === "store"`, `classify("/no-such-page") === "store"`, `classify("/media/products/a/0123abcd.webp") === "api"`.
  - `inline-scripts.test.ts`: the only `dangerouslySetInnerHTML` uses in non-test `src/**` are the three listed in Business values. The JSON one has `type="application/json"` and the JSON-LD one has `type="application/ld+json"`.
  - `next-config.test.ts`: the pinned config gains `poweredByHeader: false`, and `await config.headers()` equals `securityHeaderRules({ dev: false, onVercel: false })` under the test env.
- [ ] **Step 3: Run** `pnpm exec vitest run --project unit src/config scripts/next-config.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 4: Implement.** `next.config.ts` reads `onVercel = Boolean(process.env.VERCEL_ENV)` and `dev = process.env.NODE_ENV === "development"` at config load. That is a build-time read inside config, not in `src/server/**`. Path sources use path-to-regexp negative lookaheads, for example `/((?!api/|admin|_next/static).*)`. Keep each pattern beside its test case.
- [ ] **Step 5: Run** it (expected: PASS), then the full local check. The e2e job must stay green: a CSP violation logs a console error, and `e2e-console` collects it.
- [ ] **Step 6: Commit** `feat(security): add the security header table and serve it from next.config`.

  Split seam if over 400 lines: the classifier and inline-script tests in a second PR (`test/security-header-guards`).

### Task H2: Header e2e per route class and the soft-navigation CSP check (PR `test/e2e-security-headers`)

**Depends on:** H1.

**Files:**
- Create: `e2e/headers.spec.ts`, `e2e/helpers/csp.ts`.
- Modify: `docs/dev/testing.md` (e2e table row), `CHANGELOG.md`.

**Interfaces:**
- Consumes: H1 `classify`, `buildCsp`, `securityHeaderRules`.
- Produces: `watchCspViolations(page: Page): () => { directive: string; blocked: string }[]` (an init script adds a `securitypolicyviolation` listener that pushes into `window.__csp`).

- [ ] **Step 1: Write the failing tests** (`e2e/headers.spec.ts`, against the built server).
  - One `request.get` per class: `/`, `/product/sacuwin-100`, `/cart`, `/login`, `/legal/privacy`, `/no-such-page` (404) and `/_next/image?url=%2Fbrand%2F…&w=64&q=75` all carry the store CSP exactly once, plus every common header. `GET /api/health` carries the API CSP. `/dev/outbox` answers 200 locally with the store CSP (it sits outside `/api`, so it is in the document class).
  - The rx file route: upload a PNG through the existing `e2e/rx-upload.spec.ts` helpers, then `GET` the file. `content-security-policy` appears once and equals `sandbox; default-src 'none'; img-src 'self'`, `referrer-policy` is `no-referrer`, and `x-content-type-options` is `nosniff`.
  - When D16 is on `main`: `/admin-viewer/pdf.html` has D16's CSP, `x-frame-options: SAMEORIGIN` and `access-control-allow-origin: *`. When D14 is on `main`: `/admin` has the admin CSP and `x-robots-tag: noindex, nofollow`. Each `test.skip`s with the reason until its file exists (checked with `fs.existsSync`).
  - `/login` cannot be framed: a page on another origin served by `page.route` embeds `/login` in an iframe, and the frame never loads (`frame-ancestors 'none'`).
  - No response has `x-powered-by`.
  - **Review Focus 1:** with `watchCspViolations`, go to `/`, add Sacuwin 100 from the home rail, open the cart through the pill (a client navigation), follow Checkout to `/login?next=/checkout`, and sign in with the dev outbox OTP. The client navigation lands on `/checkout`. Assert zero violations, and that the first document's `content-security-policy` contains `https://checkout.razorpay.com` and `https://vercel.com/api/blob/`. When O17 is on `main`, also choose online payment with `ONLINE_PAYMENTS_PREVIEW=1` and press Pay. The fake pay page loads with zero violations, and a `page.route` stub for `https://checkout.razorpay.com/v1/checkout.js` (an empty 200 script) is requested and not blocked. In another test, client-navigate to `/account/prescriptions` and assert zero violations.
- [ ] **Step 2: Run** `pnpm test:e2e e2e/headers.spec.ts` against a build **without** H1's config (stash it). Expected: FAIL. Then with it: expected PASS.
- [ ] **Step 3: Commit** `test(e2e): assert the security headers on every route class`.

### Task H3: Central logger with redaction and the console guard (PR `feat/log-redaction`)

**Files:**
- Create: `src/server/log.ts`, `src/server/log.test.ts`, `src/server/log-guard.test.ts`.
- Modify: `eslint.config.mjs` (`no-console: "error"` for `src/**`, off for `src/server/log.ts`, tests and the two error boundaries), `AGENTS.md` (Business invariants: "server code logs only through `log`"; Do not), `docs/dev/architecture.md` (log row), `CHANGELOG.md`.

**Interfaces:**
- Produces:
  - `type LogValue = string | number | boolean | null`; `type LogFields = Record<string, LogValue>`.
  - `log.info(event: string, fields?: LogFields): void`, `log.warn(event: string, fields?: LogFields): void`, `log.error(event: string, err?: unknown, fields?: LogFields): void`. Each writes one `JSON.stringify({ level, event, ...fields, err? })` line through `console.log`, `console.warn` or `console.error`.
  - `redactValue(v: LogValue): LogValue` (keeps numbers, booleans and null; keeps a string only if it matches a kept shape and contains no scrubbed pattern; otherwise `"[redacted]"`). `scrub(text: string): string` (replaces each scrubbed pattern with `[redacted]`). An event that fails the event shape after scrubbing is logged as `"[redacted event]"`. A field key that fails the key shape is dropped.
  - `errorInfo(err: unknown): { err: string; code?: string; detail?: string }` (`detail` only for `EnvError`, scrubbed).
  - `RAW_CONSOLE_RATCHET: readonly string[]` (in `log-guard.test.ts`): the 21 non-client `src/**` files that use `console.` at 23d14d3, listed by path.

- [ ] **Step 1: Write the failing tests.**
  - `log.test.ts` (**Review Focus 3**), spying on `console.*`. Each row is a call and its expected JSON:
    - `{ orderId: "65a1b2c3d4e5f60718293a4b" }` kept;
    - `{ number: "AAR-2611-00042" }` kept;
    - `{ paymentId: "pay_Nd3kL0aB9xYz12" }` kept;
    - `{ outcome: "refund_pending" }` kept;
    - `{ name: "Asha Rao" }` → `"[redacted]"`;
    - `{ name: "Priyanka" }` → `"[redacted]"`;
    - `{ phone: "+919876543210" }` → `"[redacted]"`;
    - `{ email: "asha.rao@example.com" }` → `"[redacted]"`;
    - `{ line1: "12, MG Road" }` → `"[redacted]"`;
    - `{ otp: "482913" }` → `"[redacted]"`;
    - `{ token: "<64 hex>" }` → `"[redacted]"`;
    - `{ key: "rzp_live_AbCdEf123" }` → `"[redacted]"`;
    - event `"user 9876543210 failed"` → `"user [redacted] failed"`;
    - `log.error("x", Object.assign(new Error("asha@example.com"), { name: "MongoServerError" }))` → `err: "MongoServerError"` and no `asha` anywhere in the line;
    - `log.error("health: invalid environment", new EnvError("Invalid environment variables:\nMONGODB_URI: …mongodb+srv://u:p@h/db"))` → `detail` has `MONGODB_URI` and no `u:p@`.

    Also: numbers and booleans pass; a key `"bad key!"` is dropped.
  - `log-guard.test.ts`: list non-test `src/**/*.{ts,tsx}` files. Any file not in `RAW_CONSOLE_RATCHET`, not `src/server/log.ts` and not starting with `"use client"` that matches `/\bconsole\s*\.\s*(log|info|warn|error|debug|trace)\b/` fails, naming the file. Every ratchet entry must still match; once it doesn't, the test says "remove it from the ratchet". `RAW_CONSOLE_RATCHET.length <= 21`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/server/log.test.ts src/server/log-guard.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The logger never throws: a failing `JSON.stringify` logs `{"level":"error","event":"log failure"}`.
- [ ] **Step 4: Run** it (expected: PASS), `pnpm lint`, then the full local check.
- [ ] **Step 5: Commit** `feat(log): add the redacting logger and forbid raw console in server code`.

### Task H4: Production gates (PR `feat/production-gate`, Opus)

**Files:**
- Create: `src/server/production-gate.ts`, `src/server/production-gate.test.ts`, `src/instrumentation.ts`, `src/instrumentation.test.ts`.
- Modify: `scripts/vercel-build-gate.ts` (+ `.test.ts`), `src/server/deps.test.ts` (the mock audit table), `docs/dev/deploy.md` ("Production gates" becomes current, the gate key table), `docs/dev/setup.md` (env notes), `docs/handoff.md` (deploy blockers 3 and 6: the gate now enforces them), `AGENTS.md` (Environments), `CHANGELOG.md`.

**Interfaces:**
- Consumes: `PENDING_ROUTES` (`src/config/routes.ts`); `pendingLegalFields`, `SITE_CONFIG` (`src/config/site.ts`); `targetsProductionDb`, `PRODUCTION_DB_NAME` (`src/server/providers/guard.ts`). Every import uses a relative path with a `.ts` extension, so plain `node --experimental-strip-types` can load it.
- Produces:
  - `type GateProblem = { key: string; message: string }` (the message names keys and rules, never a value).
  - `productionGateProblems(env: Record<string, string | undefined>, ctx?: { pendingRoutes?: readonly string[]; legalPending?: readonly string[]; onlinePayments?: boolean }): GateProblem[]`. Returns `[]` unless `env.VERCEL_ENV === "production"`. The defaults come from the real config. It checks every key in Business values, in that order.
  - `class ProductionGateError extends Error` (`name = "ProductionGateError"`, `keys: string[]`); `assertProductionReady(env = process.env): void`.
  - `src/instrumentation.ts` `register()`: on `process.env.NEXT_RUNTIME === "nodejs"`, `await import("./server/production-gate")` and call `assertProductionReady()`.
  - `vercelBuildProblems(env)` returns its existing problems **plus** `productionGateProblems(env)`. Its `BuildProblem.key` widens to `string`.

- [ ] **Step 1: Write the failing tests.**
  - `production-gate.test.ts`: a `GOOD` production env fixture with generated secrets, `ctx` with no pending routes, no legal gaps and `onlinePayments: false` → `[]`. Each Business-values key, broken one at a time, yields exactly that key. Also:
    - `APP_URL` cases `http://x.in`, `https://localhost:3000`, `https://127.0.0.1`, `https://app.localhost` and `https://[::1]` are each refused, and `https://aarvion.vercel.app` passes;
    - `MONGODB_URI=mongodb+srv://h/aarvion_preview` with `MONGODB_DB=aarvion_prod` → `MONGODB_DB`;
    - `RAZORPAY_KEY_ID=rzp_test_x` passes with `onlinePayments: false` and fails with `true`;
    - `PENDING_ROUTES` with `["/account"]` → one problem naming `/account`;
    - `VERCEL_ENV=preview` with every key broken → `[]`.
  - **Review Focus 4:** a full Preview env copied into production yields at least `SMS_PROVIDER`, `EMAIL_PROVIDER`, `PAYMENTS_PROVIDER`, `ALLOW_MOCKS_IN_PROD_BUILD`, `MONGODB_DB`, `APP_URL` and `CRON_SECRET`. No message contains any env value (asserted by searching every message for each fixture value).
  - `vercel-build-gate.test.ts`: production with `GOOD` → `[]`; with one gate problem → it is listed; the existing Blob cases are unchanged.
  - `instrumentation.test.ts`: `register()` with `NEXT_RUNTIME=nodejs`, `VERCEL_ENV=production` and a bad env rejects with `ProductionGateError` listing the keys; with `VERCEL_ENV=preview` it resolves; with `NEXT_RUNTIME=edge` it resolves without importing.
  - `deps.test.ts` (the mock audit): with `VERCEL_ENV=production`, `getDeps()` refuses `SMS_PROVIDER=mock`, `EMAIL_PROVIDER=mock`, `PAYMENTS_PROVIDER=fake`, `FILE_STORE=memory` and `FILE_STORE=local`, and with `MONGODB_DB=aarvion_prod` and no `VERCEL_ENV` likewise. Each case is a row. Any row that fails today is a finding: fix it in this PR with its own commit and ruling.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/server/production-gate.test.ts src/instrumentation.test.ts scripts/vercel-build-gate.test.ts src/server/deps.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The e2e build (no `VERCEL_ENV`) is unaffected.
- [ ] **Step 4: Run** it (expected: PASS), and `VERCEL_ENV=production pnpm vercel-build` locally. Expected: exit 1 listing `PENDING_ROUTES`, `SITE_CONFIG` and the env keys, with no values. Then run the full local check.
- [ ] **Step 5: Commit** `feat(deploy): refuse a misconfigured production build and boot`.

### Task H5: Production deploy runbook, smoke script and launch checklist (PR `feat/prod-smoke`)

**Depends on:** H1, H2, H4.

**Files:**
- Create: `scripts/prod-smoke.ts`, `scripts/prod-smoke.test.ts`, `docs/dev/runbooks/deploy-to-production.md`, `scripts/vercel-json.test.ts`.
- Modify: `package.json` (`"smoke:prod": "tsx scripts/prod-smoke.ts"`), `vercel.json` (`"regions": ["bom1"]`), `src/components/cart/cart-sync.tsx` (drop `CART_UI_STORAGE_KEY` and `forgetLegacy`, KR8 M4) and its test, `docs/dev/deploy.md` ("First deploy" points at the runbook), `docs/dev/runbooks/handle-a-failed-deploy.md` (it is no longer marked "planned"), `docs/dev/README.md`, `AGENTS.md` (Commands), `CHANGELOG.md`.

**Interfaces:**
- Consumes: H1 `classify`, `securityHeaderRules`; `START_PAGES` (`e2e/helpers/pages.ts`); `PENDING_ROUTES`.
- Produces:
  - `type SmokeResult = { check: string; ok: boolean; detail: string }`.
  - `smokeChecks(base: URL, fetchImpl: typeof fetch): Promise<SmokeResult[]>`, with these checks:
    - `/api/health` is 200 with `status: "ok"` and `db: "ok"`;
    - every `START_PAGES` entry is 200;
    - each route class has its exact headers (H1's table);
    - `/robots.txt` and `/sitemap.xml` use `base`'s host, and no sitemap URL is `localhost`;
    - `/product/sacuwin-100` has one `application/ld+json` with `"@type":"Product"`, an absolute `https` `og:image` on `base`'s host, and `og:title`;
    - `/dev/outbox` is 404;
    - `/api/admin/me` (when D2 exists) and `/api/auth/me` are 401 without a cookie;
    - no `x-powered-by`.
  - CLI: `pnpm smoke:prod https://<host>` prints one line per check and exits 1 on any failure. It sends no cookie, no secret and no form.

- [ ] **Step 1: Write the failing tests.** `prod-smoke.test.ts` runs `smokeChecks` against an injected `fetch` that serves canned responses: all good → every `ok`; a localhost sitemap → that check fails; a missing HSTS → the headers check fails, naming the class. `vercel-json.test.ts` pins `regions: ["bom1"]` and every cron entry (the reconcile entry, and N's and H10's once on `main`).
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit scripts/prod-smoke.test.ts scripts/vercel-json.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the script.
- [ ] **Step 4: Write the runbook** `deploy-to-production.md`. Steps, in order:
  1. owner gates checked (the G-table);
  2. env per scope, including the gate key table;
  3. `pnpm db:indexes --check` (H11), then `pnpm db:indexes` and `pnpm seed` against `aarvion_prod` from a checkout with dev dependencies (`tsx`, the F carry);
  4. `pnpm staff list` shows at least one active admin;
  5. deploy `main` and watch the build gate;
  6. `pnpm smoke:prod <url>`;
  7. the **manual smoke**:
     - a real OTP to the team number (G13) by SMS and by email;
     - a staff COD test order placed, then cancelled by staff, with its messages checked;
     - an Rx upload (Blob) and view, and the Safari / iOS and Android checks (G11);
     - Google's Rich Results test on a product URL;
     - a WhatsApp link preview of a product URL;
     - Lighthouse mobile on `/` and a product page;
     - watching OTP send volume and 429s for a week;
  8. rollback: Vercel "Promote" of the previous deployment, plus `handle-a-failed-deploy.md`.

  Also add the KR8 M4 removal here as a checklist line, with its code change in this PR.
- [ ] **Step 5: Run** the tests (expected: PASS), the full local check, and `pnpm smoke:prod http://localhost:3100` against `pnpm start`. Expected: every check passes except the HSTS-on-localhost note and the `health db` check if Mongo is down. The script treats `http://localhost` as a local run and skips the `https` checks, saying so.
- [ ] **Step 6: Commit** `feat(deploy): add the production smoke script and runbook`, then `chore(cart): drop the pre-launch legacy cart key cleanup`.

### Task H6: Sign out (PR `feat/sign-out`)

**Files:**
- Create: `src/components/auth/sign-out-button.tsx`, `src/components/auth/sign-out-button.test.tsx`.
- Modify: `src/components/auth/api.ts` (+ `signOut`), `src/components/auth/api.test.ts`, `src/components/auth/login-copy.ts` (Sign out strings, marked awaiting owner approval), `src/app/(store)/account/prescriptions/page.tsx` (place it in the page head), `e2e/auth.spec.ts`, `docs/owner/copy-approvals.md`, `docs/handoff.md` (deploy blocker 6: the sign-out half is done), `CHANGELOG.md`.

**Interfaces:**
- Consumes: `POST /api/auth/logout` (204, clears the cookie); `CART_GUEST_STORAGE_KEY` (`src/lib/cart/cart.ts`); `toast()`; the prototype's `#i-out` icon (add it to the icon sprite from `design/prototype` if it is missing).
- Produces:
  - `signOut(fetchImpl = fetch): Promise<"ok" | "failed">`: a same-origin `POST /api/auth/logout` with `credentials: "same-origin"`. On 204 or 401 it removes `CART_GUEST_STORAGE_KEY` from `sessionStorage` (in a try/catch) and returns `"ok"`; otherwise `"failed"`.
  - `SignOutButton({ className?: string })`: the prototype markup (`button.btn.btn-quiet` with the `out` icon and "Sign out"). On click it disables itself, then on `"ok"` calls `window.location.assign(ROUTES.home)`. On `"failed"` it re-enables and shows `toast("We could not sign you out. Please try again.")`.

- [ ] **Step 1: Write the failing tests.**
  - `api.test.ts`: `signOut` with a 204 → `"ok"` and the guest key removed; with a 500 → `"failed"` and the key kept; with a 401 → `"ok"`.
  - `sign-out-button.test.tsx`: a click disables the button and calls `location.assign("/")` on success; on failure the toast text and an enabled button; the button's accessible name is "Sign out".
  - `e2e/auth.spec.ts`: sign in through the dev outbox, open `/account/prescriptions` and press Sign out. The page lands on `/`, the account pill reads "Sign in", `GET /api/auth/me` is 401, and the `sessions` row is gone. Going back to `/account/prescriptions` shows the sign-in panel and no patient name.
- [ ] **Step 2: Run** `pnpm exec vitest run --project ui src/components/auth && pnpm exec vitest run --project unit src/components/auth/api.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Do not add the button to the header: the first-load budgets must not move, and the `budgets.spec.ts` numbers stay as they are.
- [ ] **Step 4: Run** it (expected: PASS), then the full local check including e2e.
- [ ] **Step 5: Commit** `feat(auth): add a Sign out action to the account pages`.

### Task H7: Move server logging onto the logger (PR `refactor/server-logging`, then `refactor/server-logging-2`)

**Depends on:** H3.

**Files:**
- Modify: every file in `RAW_CONSOLE_RATCHET`. Part 1: `src/server/orders/*`, `src/server/payments/*`, `src/app/api/payments/**`. Part 2: the rest (`src/server/auth/login.ts`, `src/server/http.ts`, `src/server/prescriptions/upload.ts`, `src/app/api/{health,auth/logout,account/addresses,prescriptions}/**`, `src/app/dev/styleguide/page.tsx`). Also `src/server/log-guard.test.ts` (each migrated file leaves the ratchet) and `CHANGELOG.md`.

**Interfaces:**
- Consumes: H3 `log`.
- Produces: no new API. Each `console.error("x", id, e.name)` becomes `log.error("x", e, { orderId: id })` with a named field. `console.info` becomes `log.info`. Event strings stay as they are so existing log searches keep working.

- [ ] **Step 1: Write the failing test.** Remove the part's files from `RAW_CONSOLE_RATCHET`. `log-guard.test.ts` now fails, naming them.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/server/log-guard.test.ts`. Expected: FAIL.
- [ ] **Step 3: Migrate** each call site. Any existing test that spies on `console.error` for a call site (for example the webhook and reconcile tests) is updated to expect the JSON line with the same event and ids. An id that was logged as a bare string becomes a named field.
- [ ] **Step 4: Run** the guard (expected: PASS), `pnpm exec vitest run --project unit --project int` on the touched folders, then the full local check.
- [ ] **Step 5: Commit** `refactor(log): route order and payment logs through the logger` (part 1), then `refactor(log): route the remaining server logs through the logger` (part 2). After part 2, `RAW_CONSOLE_RATCHET` is `[]`. N and D tasks merged after H3 must use `log` (their plans already say "error names only").

### Task H8: Personal data export (PR `feat/privacy-export`)

**Files:**
- Create: `src/server/privacy/export.ts`, `src/app/api/account/privacy/export/route.ts`, `tests/int/privacy-export.test.ts`.
- Modify: `src/server/audit.ts` (+ `privacy.export`, and the four other privacy and retention actions, so H9 and H10 do not touch the hotspot again), `docs/dev/architecture.md` (route, rate-limit key), `CHANGELOG.md`.

**Interfaces:**
- Consumes: `requireUser`, `sessionRefreshHeaders`, `hitRateLimit`; `getUserById`; `listAddresses`; `listOrdersForUser` (O); `listRxForUser`; `readCart`; N5's collection when it is registered.
- Produces:
  - `type PersonalExport = { format: "aarvion-export-v1"; exportedAt: string; account: { id; phone; email; phoneVerifiedAt; emailVerifiedAt; name; createdAt; lastLoginAt; consents }; addresses: AddressView[]; orders: { number; status; createdAt; lines: { name; packLabel; qty; unitPaise }[]; totals; address; payment: { method; status }; history: { status; at }[] }[]; prescriptions: { id; patientName; status; rxDate; validUntil; uploadedAt; kind; pages; rejection: { reason; note } | null }[]; cart: { slug; qty }[]; notifications: { type; channel; status; createdAt }[] }`. Dates are ISO strings. It holds no internal ids except the user's own and prescription ids, and never another person's data (no reviewer name, no staff fields).
  - `buildExport(userId: ObjectId, now: Date): Promise<PersonalExport>`.
  - `GET /api/account/privacy/export` → 200 `application/json; charset=utf-8` with `Content-Disposition: attachment; filename="aarvion-data-<YYYY-MM-DD IST>.json"` and `Cache-Control: private, no-store`, audited `privacy.export` (fail closed: no bytes without the audit row); 401 when signed out; 429 over 5 per 24 h.
  - `AuditAction` += `privacy.export`, `privacy.request`, `privacy.erase`, `privacy.refuse`, `retention.run`.

- [ ] **Step 1: Write the failing tests** (`tests/int/privacy-export.test.ts`): seed a user with 2 addresses, an order (O's helpers), a rejected Rx with a note, and a cart. The export contains each of them. It contains no `review.by`, `byName` or `pharmacistRegNo`, no `internalNotes`, no other user's order (a second user is seeded), and no `file.key` or `sha256`. A failing audit write (stub) → 500 and no body. The 6th call in 24 h → 429 with `Retry-After`. Signed out → 401. The response headers are as above.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/privacy-export.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), `pnpm exec vitest run --project unit src/server/route-config.test.ts`, then the full local check.
- [ ] **Step 5: Commit** `feat(privacy): let a customer download their data`.

### Task H9: Deletion requests and the owner's erase command (PR `feat/privacy-erase`, Opus)

**Depends on:** H8.

**Files:**
- Create: `src/server/privacy/requests.ts`, `src/server/privacy/erase.ts`, `src/app/api/account/privacy/delete-request/route.ts`, `scripts/privacy.ts`, `tests/int/privacy-erase.test.ts`, `docs/dev/runbooks/handle-a-privacy-request.md`.
- Modify: `src/server/db/register-all.ts`, `package.json` (`"privacy": "tsx --env-file-if-exists=.env.local scripts/privacy.ts"`), `docs/dev/architecture.md` (collection row, indexes, rate-limit key), `docs/dev/README.md`, `AGENTS.md` (Commands; Business invariants: what an erase keeps), `CHANGELOG.md`.

  Split seam if over 400 lines: requests, the route and the indexes in the first PR; the erase and the CLI in the second.

**Interfaces:**
- Consumes: `withTransaction`; `appendAudit`; `revokeUserSessions`; `CARTS_COLLECTION`; `USERS_COLLECTION`; `ORDERS_COLLECTION` with index `rxId_status`; the `prescriptions` collection; `getDeps().files.delete`; N5's `notifications` (when it is registered).
- Produces:
  - Collection `privacy_requests`: `{ _id, userId, kind: "delete", status: "open" | "done" | "refused", reason: "open_orders" | "staff_account" | "legal_hold" | "other" | null, createdAt, closedAt: Date | null }`. Indexes: `userId_open_unique` (`{ userId: 1 }`, unique, partial `{ status: "open" }`) and `closedAt_ttl` (`expireAfterSeconds: 94_672_800`).
  - `openDeleteRequest(userId, now): Promise<{ id: string; created: boolean }>` (an upsert with one E11000 retry; audit `privacy.request` on create); `getDeleteRequest(userId): Promise<{ id; status; reason; createdAt; closedAt } | null>` (the latest one).
  - `POST /api/account/privacy/delete-request` → 201 `{ id, status: "open" }`, or 200 with the existing open one; 3 per 24 h. `GET` → 200 `{ request: … | null }`. Both signed in, same origin, `no-store`.
  - `eraseUser(i: { requestId: ObjectId; now: Date }): Promise<{ ok: true; counts: { sessions; carts; prescriptions; notifications; files } } | { ok: false; error: "not_found" | "not_open" | "open_orders" | "staff_account" }>`. In one transaction (driver retry on `TransientTransactionError`):
    1. read the request (it must be open) and the user (a missing user means already erased: mark the request done);
    2. refuse `staff_account` when `role !== "customer"`;
    3. refuse `open_orders` when any order of the user has a status other than `delivered` or `cancelled`;
    4. collect the user's prescriptions that no order references (`orders.findOne({ rxId })`);
    5. delete those records, the user, the cart (`deleteOne`, which conflicts with a placement's cart write), the sessions and the notifications;
    6. set the request `done` with `closedAt`;
    7. append `privacy.erase` (meta: counts only).

    After the commit, delete the collected files one by one, best effort (logged by error name; N8's sweep catches any left behind). A refusal sets the request `refused` with the reason and appends `privacy.refuse`.
  - `refuseRequest(i: { requestId; reason: "legal_hold" | "other"; now })`.
  - CLI: `pnpm privacy list` (open requests: request id, user id, created; ids only); `pnpm privacy erase --request <id> --confirm <userIdHex>` (exits 1 unless `--confirm` equals the request's user id); `pnpm privacy refuse --request <id> --reason legal_hold|other`.

- [ ] **Step 1: Write the failing tests** (`tests/int/privacy-erase.test.ts`).
  - A request opens once; a second POST returns the same id; the 4th POST in 24 h → 429.
  - An erase of a customer with a delivered order whose Rx is A, plus an unreferenced Rx B:
    - the user, sessions, cart and B are gone, and B's file is gone from the memory store;
    - the order and A (with its file) remain;
    - the request is `done`, and there is one `privacy.erase` row with counts and no identifiers in `meta`;
    - an OTP verify for the old phone now creates a new user (a new `_id`).
  - An erase with a `placed` order → `open_orders`, the request is `refused`, and nothing is deleted.
  - An erase of a pharmacist → `staff_account`.
  - `--confirm` with the wrong id → the CLI exits 1 and changes nothing.
  - **Review Focus 5:** 20 rounds, each a fresh user with an approved valid Rx and a cart, run in parallel with `eraseUser` and O6's `placeOrder` (`src/server/orders/place.ts`, COD). After each round, either the erase is `ok` and no order exists for that user id, or the order exists and the erase is `open_orders`. Never an order whose user is gone with the erase reporting `ok`, and never a placement that succeeded with its cart deleted.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/privacy-erase.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Then write the runbook: how to verify the requester (the request comes from their signed-in session, so no extra identity check), the 30-day target, what is kept and why, and how to tell the customer (the account page shows the status; P1).
- [ ] **Step 4: Run** it (expected: PASS), `pnpm db:indexes` against local, then the full local check.
- [ ] **Step 5: Commit** `feat(privacy): record account deletion requests`, then `feat(privacy): add the owner's erase command`.

### Task H10: Retention: TTLs, the prescription retention cron and the data inventory (PR `feat/privacy-retention`, Opus)

**Depends on:** H8 (audit actions), H9 (the `privacy_requests` registration).

**Files:**
- Create: `src/server/privacy/inventory.ts`, `src/server/privacy/inventory.test.ts`, `src/server/privacy/retention.ts`, `src/app/api/cron/retention/route.ts`, `tests/int/privacy-retention.test.ts`.
- Modify: `src/server/audit.ts` (index `at_ttl`), `src/server/cart/carts.ts` (index `updatedAt_ttl`), `vercel.json` (+ the retention cron), `src/app/(store)/legal/privacy/page.tsx` (render the retention list from the inventory when `RETENTION_NOTICE_APPROVED`; `<Pending />` otherwise) and its test, `docs/dev/deploy.md` (Cron jobs), `docs/dev/architecture.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: `getRegisteredIndexes`, `register-all.ts`; `assertCronAuth`; `withTransaction`; `appendAudit`; `getDeps().files`; O's `rxId_status` index.
- Produces:
  - `type Retention = { kind: "ttl"; index: string; seconds: number } | { kind: "job"; job: "prescriptions"; ms: number } | { kind: "kept"; why: "account" | "legal_record" | "not_personal" }`.
  - `PERSONAL_DATA: readonly { collection: string; personal: boolean; retention: Retention; notice: string }[]`. `notice` is the plain-English line the privacy page shows once approved (awaiting the owner).
  - `AUDIT_TTL_SEC`, `CART_TTL_SEC`, `PRIVACY_REQUEST_TTL_SEC`, `RX_RETENTION_MS` (Business values); `RETENTION_NOTICE_APPROVED = false`.
  - `runRetention(now: Date, opts?: { budgetMs?: number; batch?: number }): Promise<{ examined: number; deleted: number; kept: number; files: number; stopped: "done" | "budget" }>`. It reads `prescriptions` with `status: { $ne: "pending" }` and `createdAt <= now − RX_RETENTION_MS`, oldest first, at most 200. For each, in a transaction: if any order has `rxId: _id`, it is kept; else `deleteOne({ _id, status: <as read> })`. After the commit it deletes the file, best effort. One `retention.run` audit row (system actor, counts) when anything was deleted. A Mongo error ends the run before any further deletion.
  - `GET /api/cron/retention`: `await connection()`, `assertCronAuth(req)`, `runRetention(getDeps().now(), { budgetMs: 50_000 })` → 200 with the counts. `maxDuration = 60`.

- [ ] **Step 1: Write the failing tests.**
  - `inventory.test.ts`: import `register-all`. Every registered collection appears in `PERSONAL_DATA` exactly once, and every entry's collection is registered (or is N's `notifications`, which is skipped until registered). Every `ttl` entry names an index on that collection whose `expireAfterSeconds` equals `seconds` (the existing `expiresAt_ttl` ones use `0` with an absolute `expiresAt`, so their entry has `seconds: 0`). `audit_logs` → `at_ttl` 252,460,800; `carts` → `updatedAt_ttl` 15,552,000; `privacy_requests` → `closedAt_ttl` 94,672,800; `prescriptions` → the job with 63,115,200,000.
  - The privacy page test: with `RETENTION_NOTICE_APPROVED` false, "How long we keep each kind of data" renders "To be added". With it mocked true, it renders one item per `personal` entry with its `notice`, and `findClaims` → `[]`. The page still says "You can download your data, or ask us to delete your account, from your account page."
  - `tests/int/privacy-retention.test.ts`:
    - a rejected Rx from 25 months ago with no order → deleted, with its file;
    - an approved Rx from 25 months ago referenced by a delivered order → kept (**Review Focus 5**);
    - a `pending` Rx from 3 years ago → untouched;
    - a rejected Rx from 23 months ago → untouched;
    - with `batch: 1`, two eligible → `deleted: 1`, and the next run deletes the other;
    - a stubbed `files.delete` failure → the record is still deleted (the sweep removes the file later) and `files: 0`;
    - one `retention.run` row whose `meta` holds only counts;
    - the cron route: wrong bearer → 401; `CRON_SECRET` unset → 500 `server_misconfigured`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/server/privacy && pnpm exec vitest run --project int tests/int/privacy-retention.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The new TTL indexes have new names, so no index is changed in place. `pnpm db:indexes` creates them.
- [ ] **Step 4: Run** it (expected: PASS), then the full local check.
- [ ] **Step 5: Commit** `feat(privacy): add retention limits and the prescription retention cron`.

  Split seam if over 400 lines: the inventory, the TTLs and the privacy page in the first PR; the job and the cron in the second.

### Task H11: Index drift detection (PR `feat/db-index-drift`)

**Files:**
- Modify: `src/server/db/indexes.ts` (+ `findIndexDrift`), `scripts/db-indexes.ts` (`--check`), `tests/int/db-indexes.test.ts`, `docs/decisions/db.md`, `docs/dev/data.md`, `CHANGELOG.md`.

**Interfaces:**
- Produces: `type IndexDrift = { collection: string; name: string; problem: "missing" | "options_differ" | "key_differs" | "unregistered"; detail: string }`; `findIndexDrift(db: Db): Promise<IndexDrift[]>` compares `key`, `unique`, `partialFilterExpression`, `expireAfterSeconds` and `sparse` by name, and ignores `_id_`. `pnpm db:indexes --check` prints each drift and exits 1 on any, writing nothing.

- [ ] **Step 1: Write the failing tests** (`tests/int/db-indexes.test.ts`): after `ensureIndexes`, `[]`. Drop one → `missing`. Recreate `expiresAt_ttl` with a different `expireAfterSeconds` → `options_differ`. Add a stray `foo_1` → `unregistered`. `--check` (spawned with the memory server URI) exits 1 and the collection's indexes are unchanged.
- [ ] **Step 2: Run** `pnpm exec vitest run --project int tests/int/db-indexes.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), then the full local check.
- [ ] **Step 5: Commit** `feat(db): detect index drift with db:indexes --check`.

### Task H12: Image re-encode queue and the parked server minors (PR `fix/image-encode-queue`)

**Files:**
- Create: `src/server/images/queue.ts`, `src/server/images/queue.test.ts`.
- Modify: `src/server/prescriptions/file-check.ts` (the image path runs through the queue), D11's `src/server/catalogue/photos.ts` (when on `main`), `src/app/api/health/route.ts` (the parked F minors: log the ping timeout and failures by name through `log`; covered by H7 if it lands first), `docs/dev/architecture.md`, `CHANGELOG.md`.

**Interfaces:**
- Produces: `runImageJob<T>(fn: () => Promise<T>): Promise<T>`. A per-process FIFO with concurrency 1 and at most 4 waiting, after which it throws `ImageBusyError` (`name = "ImageBusyError"`), which the rx routes map to the existing retryable 503 `busy` with `Retry-After`. At module load, `sharp.concurrency(1)`.

- [ ] **Step 1: Write the failing tests:** two jobs never overlap (timestamps recorded); the 6th concurrent job rejects with `ImageBusyError`; a failing job does not block the next; the finalise route maps `ImageBusyError` to 503 with `Retry-After` (int test, with a stub that holds the queue).
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit src/server/images`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it (expected: PASS), then the full local check. Memory on a real Preview is measured in H17.
- [ ] **Step 5: Commit** `fix(rx): serialise image re-encodes per process`.

### Task H13: Accessibility and 360 px checks in e2e (PR `test/e2e-a11y`)

**Files:**
- Create: `e2e/a11y.spec.ts`.
- Modify: `package.json` (`@axe-core/playwright` exact pin, a release at least 14 days old), `scripts/deps-policy.test.ts` (allow it), `docs/dev/testing.md`, `CHANGELOG.md`.

**Interfaces:**
- Consumes: `START_PAGES`.
- Produces: none.

- [ ] **Step 1: Write the tests.**
  - For each start page at 360×740 and 1440×900: `new AxeBuilder({ page }).withTags([...Business values]).analyze()` gives `violations` equal to `[]`. On failure, print id, impact and target, never the page text.
  - At 360: `document.documentElement.scrollWidth <= 360`.
  - The sign-in dialog open (`/` → Sign in) and the cart drawer open: axe on the open overlay passes.
  - `/login` code step: the OTP input has `autocomplete="one-time-code"` and accepts paste (§9 "paste allowed in OTP").
- [ ] **Step 2: Run** `pnpm test:e2e e2e/a11y.spec.ts`. Fix any violation in its own commit (`fix(a11y): …`) before this one. If a violation needs a design change, stop and record a ruling. Never exclude a rule to pass.
- [ ] **Step 3: Run** the full local check.
- [ ] **Step 4: Commit** `test(e2e): check every start page with axe and at 360 px`.

### Task H14: Lighthouse CI on Vercel Previews (PR `ci/lighthouse-previews`)

**Files:**
- Create: `.github/workflows/lighthouse.yml`, `lighthouserc.json`, `scripts/lighthouserc.test.ts`.
- Modify: `package.json` (`@lhci/cli` exact pin, at least 14 days old), `scripts/deps-policy.test.ts`, `docs/dev/ci.md` (the workflow; not yet required, owner gate G12), `CHANGELOG.md`.

**Interfaces:**
- Produces: the workflow `lighthouse` (job id `lighthouse`), on `deployment_status`, when `github.event.deployment_status.state == 'success'` and the environment starts with `Preview`. Permissions: `contents: read` and `statuses: write`. Steps: checkout of the deployment SHA, pnpm install, then `pnpm exec lhci collect --url=<each URL on the target_url> --numberOfRuns=3 --settings.extraHeaders='{"x-vercel-protection-bypass":"${{ secrets.VERCEL_AUTOMATION_BYPASS_SECRET }}"}'` and `pnpm exec lhci assert`. No `upload` step and no artifact. `timeout-minutes: 15`. When the secret is absent, the job fails with "VERCEL_AUTOMATION_BYPASS_SECRET is not set (owner gate G3)".

- [ ] **Step 1: Write the failing test** (`lighthouserc.test.ts`): `lighthouserc.json` `ci.assert.assertions` equals the Business-values budgets exactly. The preset is mobile (no `preset: "desktop"`). `ci.upload` is absent. The URL list equals the six paths. The workflow YAML has no `upload-artifact`, no `temporary-public-storage`, and the bypass secret appears only inside `extraHeaders`.
- [ ] **Step 2: Run** `pnpm exec vitest run --project unit scripts/lighthouserc.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** The workflow cannot run until G3 and G4. Run `pnpm exec lhci collect` locally against `pnpm start` with the same config and paste the assertion summary into the PR body.
- [ ] **Step 4: Run** it (expected: PASS), then the full local check.
- [ ] **Step 5: Commit** `ci(lighthouse): assert the mobile budgets on every Preview`.

### Task H15: Budget recovery: framework chunk audit and lower ratchets (PR `perf/budget-recovery`)

**Depends on:** O17–O19, N10 and D14 merged (the last store-side first-load changes).

**Files:**
- Create: `docs/dev/performance.md` (the audit).
- Modify: `e2e/budgets.spec.ts` (constants only go down), any first-load module the audit trims, `CHANGELOG.md`.

**Interfaces:** none new.

- [ ] **Step 1: Measure.** Build with `next build`, then run `next experimental-analyze` (Turbopack's analyzer). List every first-load chunk on `/` and `/product/sacuwin-100` with its gzip size and owner: framework, Next client, shared chrome, page. Record it in `performance.md`. Check these candidates and record each verdict with numbers:
  - legacy polyfills (`browserslist` targets);
  - `partialPrefetching`'s client cost;
  - the Radix dialog in first load;
  - `input-otp` reaching first load;
  - duplicated helpers across chunks;
  - the `CartSyncLoader` and search island sizes.
- [ ] **Step 2: Trim** what the audit found, one commit per change, each with the e2e budgets green. Never swap a focused input (the K6 search ruling).
- [ ] **Step 3: Lower** `HOME_JS_BUDGET_BYTES` and `PRODUCT_JS_BUDGET_BYTES` to the measured warm values + 600 B (CI reads about 250 B higher), with the measurement in the comment. Run `pnpm test:e2e e2e/budgets.spec.ts` three times. Expected: PASS each time.
- [ ] **Step 4: Run** the full local check.
- [ ] **Step 5: Commit** `perf(budgets): audit the framework chunk and lower the ratchets`.

### Task H16: Phase H finish-review gate (PR `fix/h-finish-review`)

**Files:** whatever the review finds. Also `docs/decisions/phase-h-ledger.md` (the execution ledger persisted, redacted), `docs/decisions/rulings.md` (the provisional rulings the owner confirmed or changed), `docs/handoff.md` (Current state; deploy blockers cleared; owner gates left), `CHANGELOG.md`.

- [ ] **Step 1:** A fresh reviewer (most capable model) reads `<H1 base>..main` against this plan and `docs/requirements.md` §5.3, §9 and §10, with Review Focus 1–5 as the checklist. It also checks:
  - every CSP against Business values;
  - that no host was added without a ruling;
  - every `src/server/**` log line (shapes only);
  - the gate's key list against `docs/dev/deploy.md`;
  - that the erase keeps exactly what the rulings say;
  - that every collection is in the inventory;
  - that no workflow leaks a secret;
  - that the budgets did not move up.
  It also triages the unit and e2e flakes carried from K+R (the heavy image tests, the unidentified e2e failure): each is fixed or recorded with a ruling.
- [ ] **Step 2:** Fix findings test-first, one commit each; keep the PR at or under 400 lines, or split it.
- [ ] **Step 3:** Run the full local check and, on a Preview (G3–G5), `pnpm smoke:prod <preview-url>` plus the Review Focus 1 flow by hand with Razorpay test keys. Put the results in the PR body.
- [ ] **Step 4: Commit** `fix(security): apply the phase H finish-review fixes`.

### Task H17: First production deploy and smoke (with the owner)

**Depends on:** H16; O, N, D and P1 complete; owner gates G1–G5, G7–G11 and G13 (G6 only if online payments launch).

**Files:** `docs/handoff.md` (Current state: deployed; the URL; the smoke results), `CHANGELOG.md` (a release section), `docs/dev/deploy.md` (status line).

- [ ] **Step 1:** Follow `docs/dev/runbooks/deploy-to-production.md` step by step. Record each step's output in the PR body (`docs/deploy-production`), with no secret, phone or email.
- [ ] **Step 2:** Run `pnpm smoke:prod https://<production host>`. Expected: every check passes.
- [ ] **Step 3:** Run the manual smoke with the owner:
  - a real OTP to the team number (SMS and email);
  - a staff COD test order, then a staff cancel;
  - the Rx upload and view on Safari / iOS and Android (G11);
  - the Rich Results test (Product: valid);
  - a WhatsApp link preview (title, image);
  - Lighthouse mobile on `/` and a product page;
  - a check of the Preview image re-encode memory (H12);
  - the start of the one-week OTP volume watch.
- [ ] **Step 4:** If any check fails, promote the previous deployment (runbook rollback), fix it on a branch, and repeat.
- [ ] **Step 5: Commit** `docs(deploy): record the first production deploy`.

## After this plan

- **P1:** the Privacy tab calls H8 and H9's routes, and shows the request status and "Your data is ready" by download (no email). It puts `SignOutButton` on `/account` and deletes `"/account"` from `PENDING_ROUTES`. If the owner wants a per-channel notification preference, it is P1's (N's carry).
- **O:** O17 keeps Checkout.js on `https://checkout.razorpay.com/v1/checkout.js` and its frame on `https://api.razorpay.com`. A new Razorpay host needs a ruling and an edit to H1's table, not an inline header.
- **N:** N tasks merged after H3 log through `log`. N6 and N8's crons join `vercel.json` beside H10's (H5's test pins them).
- **D:** D11, D14 and D16 add their header entries to `src/config/security-headers.ts`, not to `next.config.ts` directly. D's erase-related carry ("removes `staff` profile fields") is replaced by H9's `staff_account` refusal.
- **Owner:** the G-table above, plus confirming each provisional ruling (especially the retention periods, the erase's kept set, `'unsafe-inline'` in `script-src` if the spike needs it, and the Lighthouse check becoming required).
